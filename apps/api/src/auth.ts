import {
  Body, CanActivate, ConflictException, Controller, ExecutionContext, Get,
  HttpCode, Injectable, Param, ParseUUIDPipe, Post, Req, Res,
  UnauthorizedException, UseGuards, NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsString, Length, MaxLength } from 'class-validator';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import { Database } from './database';

class Credentials {
  @IsEmail() @MaxLength(254) email!: string;
  @IsString() @Length(12, 128) password!: string;
}

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 131072, maxmem: 160 * 1024 * 1024 },
      (error, key) => error ? reject(error) : resolve(key));
  });
}

const cookie = 'deploydeck_session';
const lifetime = 7 * 24 * 60 * 60 * 1000;
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
export type AuthRequest = Request & { userId: string; sessionDigest: string };

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly db: Database) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthRequest>();
    return this.authorize(request);
  }

  async authorize(request: AuthRequest) {
    const token = request.cookies[cookie];
    if (typeof token !== 'string') throw new UnauthorizedException();
    const session = await this.db.session.findUnique({ where: { digest: digest(token) } });
    if (!session || session.expiresAt <= new Date()) throw new UnauthorizedException();
    request.userId = session.userId;
    request.sessionDigest = session.digest;
    return true;
  }
}

@Controller('auth')
export class AuthController {
  constructor(private readonly db: Database) {}

  @Post('register') @Throttle({ default: { limit: 8, ttl: 60000 } })
  async register(@Body() input: Credentials, @Res({ passthrough: true }) response: Response) {
    const salt = randomBytes(16).toString('hex');
    const key = await derive(input.password, salt);
    const email = input.email.toLowerCase();
    try {
      return await this.db.$transaction(async transaction => {
        const account = await transaction.user.create({
          data: { email, passwordHash: `${salt}:${key.toString('hex')}` },
        });
        await transaction.organization.create({ data: {
          name: 'Personal workspace',
          memberships: { create: { userId: account.id, role: 'OWNER' } },
          events: { create: { actorId: account.id, action: 'workspace.created' } },
        } });
        return this.issue(transaction, account.id, response);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('That email is already registered.');
      }
      throw error;
    }
  }

  @Post('login') @HttpCode(200) @Throttle({ default: { limit: 8, ttl: 60000 } })
  async login(@Body() input: Credentials, @Res({ passthrough: true }) response: Response) {
    const account = await this.db.user.findUnique({ where: { email: input.email.toLowerCase() } });
    const [salt, expected] = account?.passwordHash.split(':') ?? ['missing', '00'.repeat(64)];
    const key = await derive(input.password, salt);
    if (!timingSafeEqual(key, Buffer.from(expected, 'hex')) || !account) {
      throw new UnauthorizedException('Incorrect email or password.');
    }
    return this.issue(this.db, account.id, response);
  }

  private async issue(db: Prisma.TransactionClient, userId: string, response: Response) {
    const token = randomBytes(32).toString('hex');
    await db.session.create({ data: {
      userId, digest: digest(token), expiresAt: new Date(Date.now() + lifetime),
    } });
    response.cookie(cookie, token, {
      httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production',
      maxAge: lifetime, path: '/api',
    });
    return { userId };
  }

  @Post('logout') @HttpCode(204)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const token = request.cookies[cookie];
    if (typeof token === 'string') await this.db.session.deleteMany({ where: { digest: digest(token) } });
    response.clearCookie(cookie, { path: '/api' });
  }

  @Get('me') @UseGuards(SessionGuard)
  me(@Req() request: AuthRequest) {
    return this.db.user.findUniqueOrThrow({
      where: { id: request.userId }, select: { email: true, memberships: {
        select: { role: true, organization: { select: { id: true, name: true } } },
      } },
    });
  }
}

@Controller('workspaces') @UseGuards(SessionGuard)
export class WorkspaceController {
  constructor(private readonly db: Database) {}

  @Get(':id/projects')
  async projects(@Param('id', ParseUUIDPipe) id: string, @Req() request: AuthRequest) {
    const workspace = await this.db.organization.findFirst({
      where: { id, memberships: { some: { userId: request.userId } } },
      select: { projects: { select: {
        id: true, name: true, repository: true,
        environments: { orderBy: { name: 'asc' }, select: {
          id: true, name: true, pushRuntime: true, backendUrl: true, provider: true, destination: true, customDomain: true,
          variables: { select: { key: true }, orderBy: { key: 'asc' } },
        } },
      }, orderBy: { name: 'asc' } } },
    });
    if (!workspace) throw new NotFoundException();
    return workspace.projects;
  }
}
