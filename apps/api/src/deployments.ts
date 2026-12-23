import {
  Body, ConflictException, Controller, Get, HttpCode, NotFoundException,
  ForbiddenException, Param, ParseUUIDPipe, Post, Put, RawBodyRequest, Req, Sse, UseGuards,
} from '@nestjs/common';
import { exhaustMap, filter, timer } from 'rxjs';
import type { Request } from 'express';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { IsIn } from 'class-validator';
import { SessionGuard } from './auth';
import { Database } from './database';
import { accountRequired, GitHub } from './github';
import { ProjectGuard, ScopedRequest } from './projects';
import { Runtime, runtimes } from './runtimes';

class DeployInput {
  @IsIn(runtimes) runtime!: Runtime;
}

class PushInput {
  @IsIn(['off', ...runtimes]) runtime!: 'off' | Runtime;
}

type Snapshot = { environmentId: string; source: string; branch: string; commitSha: string;
  runtime: string; backendUrl?: string | null; rollbackOf?: string; pushHash?: string };

async function enqueue(database: Database, workspaceId: string, actorId: string | null, snapshot: Snapshot) {
  const { environmentId, rollbackOf, pushHash } = snapshot;
  try {
    return await database.$transaction(async db => {
      if (pushHash) {
        await db.$queryRaw`SELECT id FROM "Environment" WHERE id = ${environmentId}::uuid FOR UPDATE`;
        const target = await db.environment.findUnique({ where: { id: environmentId }, include: { project: { include: { repository: true } } } });
        const repo = target?.project.repository;
        if (!repo || target?.pushRuntime !== snapshot.runtime || repo.branch !== snapshot.branch ||
            `${repo.owner}/${repo.name}`.toLowerCase() !== snapshot.source.toLowerCase()) return null;
      }
      const select = { key: true, ciphertext: true };
      const variables = rollbackOf ? await db.deploymentSecret.findMany({ where: { deploymentId: rollbackOf }, select })
        : ['node', 'fastapi', 'fullstack'].includes(snapshot.runtime) ? await db.environmentVariable.findMany({ where: { environmentId }, select }) : [];
      const backendUrl = rollbackOf ? snapshot.backendUrl : snapshot.runtime === 'vite' ?
        (await db.environment.findUniqueOrThrow({ where: { id: environmentId }, select: { backendUrl: true } })).backendUrl : null;
      const record = await db.deployment.create({ data: {
        ...snapshot, backendUrl, secrets: { create: variables }, buildLog: 'Queued for the deployment worker.',
      }, select: { id: true, status: true, commitSha: true } });
      const action = rollbackOf ? 'rollback' : pushHash ? 'push' : 'queued';
      await db.auditLog.create({ data: { organizationId: workspaceId, actorId, action: `deployment.${action}:${record.id}` } });
      return record;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      if (pushHash && await database.deployment.findUnique({ where: { environmentId_pushHash: { environmentId, pushHash } } })) return null;
      throw new ConflictException('A deployment is already pending. Retry when it finishes.');
    }
    throw error;
  }
}

@Controller('hooks/github')
export class PushController {
  constructor(private readonly db: Database) {}

  @Post() @HttpCode(202)
  async receive(@Req() request: RawBodyRequest<Request>) {
    if (accountRequired()) throw new ForbiddenException('Shared push hooks are disabled in linked-account mode.');
    const secret = process.env.GITHUB_WEBHOOK_SECRET;
    const signature = request.get('x-hub-signature-256') ?? '';
    if (!secret || !request.rawBody || !/^sha256=[a-f0-9]{64}$/.test(signature)) throw new ForbiddenException();
    const expected = createHmac('sha256', secret).update(request.rawBody).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'))) throw new ForbiddenException();
    const { repository, ref, after, deleted } = request.body ?? {};
    if (request.get('x-github-event') !== 'push' || deleted || typeof ref !== 'string' || !ref.startsWith('refs/heads/') ||
        typeof after !== 'string' || !/^[a-f0-9]{40}$/.test(after) || typeof repository?.full_name !== 'string' ||
        !/^[\w-]+\/[\w.-]+$/.test(repository.full_name)) return { queued: 0 };
    const [owner, name] = repository.full_name.split('/');
    const branch = ref.slice('refs/heads/'.length);
    const pushHash = createHash('sha256').update(request.rawBody).digest('hex');
    const targets = await this.db.environment.findMany({ where: { pushRuntime: { not: null }, project: { repository: {
      owner: { equals: owner, mode: 'insensitive' }, name: { equals: name, mode: 'insensitive' }, branch,
    } } }, include: { project: true } });
    let queued = 0;
    let busy = false;
    for (const target of targets) {
      try {
        const record = await enqueue(this.db, target.project.organizationId, null, {
          environmentId: target.id, source: repository.full_name, branch, commitSha: after, runtime: target.pushRuntime!, pushHash,
        });
        if (record) queued++;
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
        busy = true;
      }
    }
    if (busy) throw new ConflictException('Redeliver after pending deployments finish.');
    return { queued };
  }
}

@Controller('workspaces/:workspaceId/projects/:projectId/environments/:environmentId/deployments')
@UseGuards(SessionGuard, ProjectGuard)
export class DeploymentController {
  constructor(private readonly db: Database, private readonly github: GitHub,
    private readonly sessions: SessionGuard, private readonly projects: ProjectGuard) {}

  @Sse('stream')
  stream(@Req() request: ScopedRequest) {
    let previous = new Map<string, string>();
    return timer(0, 2000).pipe(exhaustMap(async tick => {
      await this.sessions.authorize(request);
      await this.projects.authorize(request);
      const records = await this.history(request);
      const current = new Map(records.map(record => [record.id, JSON.stringify(record)]));
      const changed = records.filter(record => current.get(record.id) !== previous.get(record.id));
      const updated = changed.length > 0 || previous.size !== current.size;
      previous = current;
      return { data: { ids: [...current.keys()], changed }, send: updated || tick % 6 === 0 };
    }), filter(event => event.send));
  }

  @Get()
  async history(@Req() request: ScopedRequest) {
    const environmentId = request.params.environmentId;
    const select = {
        id: true, source: true, branch: true, runtime: true, commitSha: true, backendUrl: true,
        createdAt: true, status: true, buildLog: true, runtimeLog: true, stopRequested: true,
        readyAt: true, checkedAt: true, failures: true, rollbackOf: true,
        cpuPercent: true, memoryMiB: true, sampledAt: true,
    } as const;
    const recent = await this.db.deployment.findMany({ where: { environmentId }, orderBy: { createdAt: 'desc' }, take: 15, select });
    const older = await this.db.deployment.findMany({ where: {
      environmentId, status: 'RUNNING', id: { notIn: recent.map(item => item.id) },
    }, select });
    return [...recent, ...older];
  }

  @Get('detect')
  async detect(@Req() request: ScopedRequest) {
    const repo = await this.db.repository.findUnique({ where: { projectId: request.params.projectId } });
    if (!repo) throw new ConflictException('Connect a repository first.');
    await this.github.authorize(request.userId, repo);
    return this.github.detect(repo);
  }

  @Post() @HttpCode(202)
  async deploy(@Req() request: ScopedRequest, @Body() input: DeployInput) {
    const { workspaceId, projectId, environmentId } = request.params;
    const repo = await this.db.repository.findUnique({ where: { projectId } });
    if (!repo) throw new ConflictException('Connect a repository first.');
    await this.github.authorize(request.userId, repo);
    const commitSha = await this.github.commit(repo);
    const source = `${repo.owner}/${repo.name}`;
    return enqueue(this.db, workspaceId, request.userId, { environmentId, source, branch: repo.branch, commitSha, runtime: input.runtime });
  }

  @Post(':id/rollback') @HttpCode(202)
  async rollback(@Req() request: ScopedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const { workspaceId, environmentId } = request.params;
    const prior = await this.db.deployment.findFirst({ where: {
      id, environmentId, readyAt: { not: null }, status: { in: ['STOPPED', 'FAILED'] },
    } });
    if (!prior) throw new NotFoundException('No previously healthy deployment found.');
    const { source, branch, commitSha, runtime, backendUrl } = prior;
    const [owner, name] = source.split('/');
    await this.github.authorize(request.userId, { owner, name });
    return enqueue(this.db, workspaceId, request.userId, { environmentId, source, branch, commitSha, runtime, backendUrl, rollbackOf: id });
  }

  @Put('push')
  async configure(@Req() request: ScopedRequest, @Body() input: PushInput) {
    const { workspaceId, environmentId, projectId } = request.params;
    const pushRuntime = input.runtime === 'off' ? null : input.runtime;
    if (pushRuntime && accountRequired()) throw new ConflictException('Shared push hooks are disabled in linked-account mode.');
    if (pushRuntime && !process.env.GITHUB_WEBHOOK_SECRET) throw new ConflictException('Configure GITHUB_WEBHOOK_SECRET first.');
    if (pushRuntime && !await this.db.repository.findUnique({ where: { projectId } })) throw new ConflictException('Connect a repository first.');
    await this.db.$transaction([
      this.db.environment.update({ where: { id: environmentId }, data: { pushRuntime } }),
      this.db.auditLog.create({ data: { organizationId: workspaceId, actorId: request.userId, action: `deployment.push-config:${environmentId}:${input.runtime}` } }),
    ]);
    return { pushRuntime };
  }

  @Post(':id/stop') @HttpCode(202)
  async stop(@Req() request: ScopedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const { workspaceId, environmentId } = request.params;
    return this.db.$transaction(async db => {
      const result = await db.deployment.updateMany({ where: {
        id, environmentId, status: { in: ['QUEUED', 'RUNNING'] }, stopRequested: false,
      }, data: { stopRequested: true } });
      if (!result.count) throw new NotFoundException('No stoppable deployment found.');
      await db.deployment.updateMany({ where: { id, status: 'QUEUED' }, data: {
        status: 'STOPPED', buildLog: 'Cancelled before build.',
      } });
      await db.deploymentSecret.deleteMany({ where: { deploymentId: id, deployment: { status: 'STOPPED' } } });
      await db.auditLog.create({ data: {
        organizationId: workspaceId, actorId: request.userId, action: `deployment.stop:${id}`,
      } });
      return { id };
    });
  }
}
