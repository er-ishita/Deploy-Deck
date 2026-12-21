import {
  Body, ConflictException, Controller, Get, HttpCode, NotFoundException,
  Param, ParseUUIDPipe, Post, Req, UseGuards,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { IsIn } from 'class-validator';
import { SessionGuard } from './auth';
import { Database } from './database';
import { GitHub } from './github';
import { ProjectGuard, ScopedRequest } from './projects';

class DeployInput {
  @IsIn(['static', 'node']) runtime!: 'static' | 'node';
}

@Controller('workspaces/:workspaceId/projects/:projectId/environments/:environmentId/deployments')
@UseGuards(SessionGuard, ProjectGuard)
export class DeploymentController {
  constructor(private readonly db: Database, private readonly github: GitHub) {}

  @Get()
  history(@Req() request: ScopedRequest) {
    return this.db.deployment.findMany({
      where: { environmentId: request.params.environmentId },
      orderBy: { createdAt: 'desc' }, take: 15,
      select: {
        id: true, source: true, branch: true, runtime: true, commitSha: true,
        createdAt: true, status: true, buildLog: true, runtimeLog: true, port: true, stopRequested: true,
      },
    });
  }

  @Post() @HttpCode(202)
  async deploy(@Req() request: ScopedRequest, @Body() input: DeployInput) {
    const { workspaceId, projectId, environmentId } = request.params;
    const repo = await this.db.repository.findUnique({ where: { projectId } });
    if (!repo) throw new ConflictException('Connect a repository first.');
    const commitSha = await this.github.commit(repo);
    const source = `${repo.owner}/${repo.name}`;
    try {
      return await this.db.$transaction(async db => {
        const variables = input.runtime === 'node' ? await db.environmentVariable.findMany({
          where: { environmentId }, select: { key: true, ciphertext: true },
        }) : [];
        const record = await db.deployment.create({ data: {
          environmentId, source, branch: repo.branch, commitSha, runtime: input.runtime,
          secrets: { create: variables }, buildLog: 'Queued for the deployment worker.',
        }, select: { id: true, status: true, commitSha: true } });
        await db.auditLog.create({ data: {
          organizationId: workspaceId, actorId: request.userId, action: `deployment.queued:${record.id}`,
        } });
        return record;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Stop the current deployment first.');
      }
      throw error;
    }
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
