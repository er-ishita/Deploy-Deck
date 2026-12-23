import { BadGatewayException, BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Post, Query, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Length, Matches } from 'class-validator';
import { createHash, randomBytes } from 'node:crypto';
import { AuthRequest, SessionGuard } from './auth';
import { Database } from './database';
import { accountRequired } from './github';

class Callback {
  @Matches(/^[a-f0-9]{64}$/) state!: string;
  @Length(1, 512) code!: string;
}

function settings() {
  const { GITHUB_CLIENT_ID: clientId, GITHUB_CLIENT_SECRET: secret, WEB_ORIGIN: origin } = process.env;
  if (!accountRequired() || !clientId || !secret || !origin) throw new ServiceUnavailableException('Configure GitHub OAuth on the API first.');
  return { clientId, secret, redirect: `${origin}/github/callback` };
}

async function githubJson(url: string, options: RequestInit) {
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(10000) }).catch(() => null);
  if (!response?.ok) throw new BadGatewayException('GitHub authorization failed. Try connecting again.');
  return response.json().catch(() => null);
}

@Controller('github') @UseGuards(SessionGuard)
export class AccountController {
  constructor(private readonly db: Database) {}
  private readonly pending = new Map<string, { state: string; verifier: string; expires: number }>();

  @Get()
  async status(@Req() request: AuthRequest) {
    const { githubLogin } = await this.db.user.findUniqueOrThrow({ where: { id: request.userId }, select: { githubLogin: true } });
    return { required: accountRequired(), configured: !!(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET), login: githubLogin };
  }

  @Get('repositories')
  async repositories(@Req() request: AuthRequest, @Query('page') page = '1') {
    if (typeof page !== 'string' || !/^[1-9]\d{0,3}$/.test(page)) throw new BadRequestException('Invalid page.');
    const { githubId, githubLogin } = await this.db.user.findUniqueOrThrow({ where: { id: request.userId }, select: { githubId: true, githubLogin: true } });
    if (!accountRequired() || !githubLogin || !githubId) throw new ConflictException('Connect GitHub first.');
    const repos = await githubJson(`https://api.github.com/users/${githubLogin}/repos?type=owner&sort=updated&per_page=100&page=${page}`,
      { headers: { 'User-Agent': 'DeployDeck' } });
    if (!Array.isArray(repos)) throw new BadGatewayException('Cannot list repositories.');
    return { names: repos.filter(repo => repo.private === false && String(repo.owner?.id) === githubId).map(repo => repo.full_name), more: repos.length === 100 };
  }

  @Post('start')
  start(@Req() request: AuthRequest) {
    const { clientId, redirect } = settings();
    const state = randomBytes(32).toString('hex');
    const verifier = randomBytes(32).toString('base64url');
    for (const [key, item] of this.pending) if (item.expires <= Date.now()) this.pending.delete(key);
    this.pending.set(request.sessionDigest, { state, verifier, expires: Date.now() + 600000 });
    const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, state, scope: '',
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') });
    return { url: `https://github.com/login/oauth/authorize?${params}` };
  }

  @Post('callback') @HttpCode(204)
  async finish(@Req() request: AuthRequest, @Body() input: Callback) {
    const { clientId, secret, redirect } = settings();
    const pending = this.pending.get(request.sessionDigest);
    if (!pending || pending.state !== input.state || pending.expires <= Date.now()) throw new BadRequestException('Restart GitHub authorization.');
    this.pending.delete(request.sessionDigest);
    const token = await githubJson('https://github.com/login/oauth/access_token', {
      method: 'POST', headers: { Accept: 'application/json' }, body: new URLSearchParams({ client_id: clientId,
        client_secret: secret, redirect_uri: redirect, code: input.code, code_verifier: pending.verifier }),
    });
    if (!token?.access_token) throw new BadRequestException('GitHub declined authorization. Try again.');
    const user = await githubJson('https://api.github.com/user', {
      headers: { Authorization: `Bearer ${token.access_token}`, 'User-Agent': 'DeployDeck' },
    });
    if (!Number.isSafeInteger(user?.id) || !/^[a-z\d-]{1,39}$/i.test(user.login ?? '')) throw new BadGatewayException('Invalid GitHub identity.');
    try {
      const result = await this.db.user.updateMany({ where: { id: request.userId, githubId: null },
        data: { githubId: String(user.id), githubLogin: user.login } });
      if (!result.count) throw new ConflictException('Disconnect your current GitHub account first.');
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('GitHub account already linked.');
      throw error;
    }
  }

  @Delete() @HttpCode(204)
  async disconnect(@Req() request: AuthRequest) {
    this.pending.delete(request.sessionDigest);
    await this.db.user.update({ where: { id: request.userId }, data: { githubId: null, githubLogin: null } });
  }
}
