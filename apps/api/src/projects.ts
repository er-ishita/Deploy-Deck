import {
  BadRequestException, Body, CanActivate, ConflictException, Controller, Delete,
  ExecutionContext, ForbiddenException, Get, HttpCode, Injectable, NotFoundException,
  Patch, Post, Put, Req, UseGuards,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isUUID, Length, Matches } from 'class-validator';
import { AuthRequest, SessionGuard } from './auth';
import { Database } from './database';
import { BranchInput, GitHub, RepositoryInput } from './github';
import { encryptVariable } from './variables';
import { HostingInput, hostingSettings } from './hosting';

class NameInput {
  @Matches(/^[a-zA-Z0-9][a-zA-Z0-9 _.-]{0,62}(?<! )$/, { message: 'Use 1-63 characters, starting with a letter or number and no trailing spaces.' })
  name!: string;
}

class VariableInput {
  @Matches(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/) key!: string;
  @Length(1, 16384) @Matches(/^[^\0]+$/) value!: string;
}

export type ScopedRequest = AuthRequest & { params: { workspaceId: string; projectId: string; environmentId: string; key: string } };

@Injectable()
export class ProjectGuard implements CanActivate {
  constructor(private readonly db: Database) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<ScopedRequest>();
    return this.authorize(request);
  }

  async authorize(request: ScopedRequest) {
    const { workspaceId, projectId, environmentId } = request.params;
    for (const id of [workspaceId, projectId, environmentId]) {
      if (id !== undefined && !isUUID(id)) throw new BadRequestException('Invalid identifier.');
    }
    const membership = await this.db.membership.findUnique({ where: {
      userId_organizationId: { userId: request.userId, organizationId: workspaceId },
    } });
    if (!membership) throw new NotFoundException();
    if ((request.method !== 'GET' && membership.role === 'VIEWER') || (request.method === 'DELETE' && membership.role !== 'OWNER')) {
      throw new ForbiddenException();
    }
    if (projectId) {
      const project = await this.db.project.findFirst({ where: {
        id: projectId, organizationId: workspaceId,
        environments: environmentId ? { some: { id: environmentId } } : undefined,
      } });
      if (!project) throw new NotFoundException();
    }
    return true;
  }
}

@Controller('workspaces/:workspaceId/projects')
@UseGuards(SessionGuard, ProjectGuard)
export class ProjectController {
  constructor(private readonly db: Database, private readonly github: GitHub) {}

  @Get('overview')
  async overview(@Req() request: ScopedRequest) {
    const where = { environment: { project: { organizationId: request.params.workspaceId } } };
    const select = {
      id: true, commitSha: true, status: true, createdAt: true, stopRequested: true, failures: true, checkedAt: true,
      environment: { select: { id: true, name: true, projectId: true, project: { select: { name: true } } } },
    } as const;
    const [active, recent] = await this.db.$transaction([
      this.db.deployment.findMany({ where: { ...where, status: { notIn: ['STOPPED', 'FAILED'] } }, select }),
      this.db.deployment.findMany({ where, orderBy: { createdAt: 'desc' }, take: 10, select }),
    ]);
    return { active, recent };
  }

  private async change(request: ScopedRequest, action: string, operation: (db: Prisma.TransactionClient) => Promise<unknown>) {
    const { workspaceId, projectId } = request.params;
    try {
      return await this.db.$transaction(async db => {
        if (action === 'project.deleted' || action === 'environment.deleted') {
          const environmentId = request.params.environmentId;
          await db.$queryRaw`SELECT id FROM "Environment" WHERE "projectId" = ${projectId}::uuid FOR UPDATE`;
          const active = await db.deployment.findFirst({ where: {
            environment: { projectId, id: environmentId }, status: { notIn: ['STOPPED', 'FAILED'] },
          } });
          if (active) throw new ConflictException('Stop active deployments before deleting.');
        }
        const result = await operation(db);
        if (action.startsWith('repository.')) {
          await db.environment.updateMany({ where: { projectId }, data: { pushRuntime: null } });
        }
        await db.auditLog.create({ data: {
          actorId: request.userId, organizationId: workspaceId,
          action: `${action}:${projectId ?? (result as { id: string }).id}`,
        } });
        return result;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002') throw new ConflictException('That name is already in use.');
        if (error.code === 'P2025' || error.code === 'P2003') throw new NotFoundException();
      }
      throw error;
    }
  }

  @Post()
  create(@Req() request: ScopedRequest, @Body() input: NameInput) {
    return this.change(request, 'project.created', db => db.project.create({ data: {
      organizationId: request.params.workspaceId, name: input.name,
      environments: { create: ['development', 'staging', 'production'].map(name => ({ name })) },
    } }));
  }

  @Put(':projectId/environments/:environmentId/hosting')
  hosting(@Req() request: ScopedRequest, @Body() input: HostingInput) {
    const data = hostingSettings(input);
    return this.change(request, 'environment.hosting', db => db.environment.update({
      where: { id: request.params.environmentId }, data, select: { id: true },
    }));
  }

  @Patch(':projectId')
  rename(@Req() request: ScopedRequest, @Body() input: NameInput) {
    return this.change(request, 'project.renamed', db => db.project.update({
      where: { id: request.params.projectId }, data: { name: input.name },
    }));
  }

  @Delete(':projectId') @HttpCode(204)
  remove(@Req() request: ScopedRequest) {
    return this.change(request, 'project.deleted', db => db.project.delete({ where: { id: request.params.projectId } }));
  }

  @Post(':projectId/branches') @HttpCode(200)
  async branches(@Req() request: ScopedRequest, @Body() input: RepositoryInput) {
    await this.github.authorize(request.userId, input);
    return this.github.branches(input);
  }

  @Put(':projectId/repository')
  async connect(@Req() request: ScopedRequest, @Body() input: BranchInput) {
    await this.github.authorize(request.userId, input);
    const { branches } = await this.github.branches(input);
    if (!branches.includes(input.branch)) throw new BadRequestException('Branch not found. Reload branches.');
    const { owner, name, branch } = input;
    const { projectId } = request.params;
    return this.change(request, 'repository.connected', db => db.repository.upsert({
      where: { projectId }, create: { projectId, owner, name, branch }, update: { owner, name, branch },
    }));
  }

  @Delete(':projectId/repository') @HttpCode(204)
  disconnect(@Req() request: ScopedRequest) {
    return this.change(request, 'repository.disconnected', db => db.repository.delete({ where: { projectId: request.params.projectId } }));
  }

  @Post(':projectId/environments')
  environment(@Req() request: ScopedRequest, @Body() input: NameInput) {
    return this.change(request, 'environment.created', db => db.environment.create({
      data: { projectId: request.params.projectId, name: input.name },
    }));
  }

  @Delete(':projectId/environments/:environmentId') @HttpCode(204)
  removeEnvironment(@Req() request: ScopedRequest) {
    return this.change(request, 'environment.deleted', db => db.environment.delete({ where: { id: request.params.environmentId } }));
  }

  @Put(':projectId/environments/:environmentId/variables')
  variable(@Req() request: ScopedRequest, @Body() input: VariableInput) {
    const environmentId = request.params.environmentId.toLowerCase();
    const { key, value } = input;
    const ciphertext = encryptVariable(environmentId, key, value);
    return this.change(request, 'variable.saved', db => db.environmentVariable.upsert({
      where: { environmentId_key: { environmentId, key } }, create: { environmentId, key, ciphertext },
      update: { ciphertext }, select: { key: true },
    }));
  }

  @Delete(':projectId/environments/:environmentId/variables/:key') @HttpCode(204)
  removeVariable(@Req() request: ScopedRequest) {
    const { environmentId, key } = request.params;
    return this.change(request, 'variable.deleted', db => db.environmentVariable.delete({
      where: { environmentId_key: { environmentId, key } }, select: { key: true },
    }));
  }
}
