import 'reflect-metadata';
import { ConsoleLogger, Controller, Get, Module, ValidationPipe } from '@nestjs/common';
import { requestLog } from './telemetry';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import type { Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import { AuthController, SessionGuard, WorkspaceController } from './auth';
import { Database } from './database';
import { ProjectController, ProjectGuard } from './projects';
import { GitHub } from './github';
import { AccountController } from './github-account';
import { DeploymentController, PushController } from './deployments';

@Controller()
class HealthController {
  constructor(private readonly db: Database) {}

  @Get('health')
  async health() {
    await this.db.$queryRaw`SELECT 1`;
    return { status: 'ok' };
  }
}

@Module({
  imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 20 }])],
  controllers: [AuthController, AccountController, WorkspaceController, ProjectController, DeploymentController, PushController, HealthController],
  providers: [Database, SessionGuard, ProjectGuard, GitHub, { provide: APP_GUARD, useClass: ThrottlerGuard }],
})
class AppModule {}

export async function createApp() {
  const origin = process.env.WEB_ORIGIN;
  if (!origin) throw new Error('WEB_ORIGIN is required');
  const app = await NestFactory.create(AppModule, { rawBody: true, logger: new ConsoleLogger({ json: true }) });
  if (process.env.TRUST_LOCAL_PROXY === 'true') app.getHttpAdapter().getInstance().set('trust proxy', 'loopback');
  app.setGlobalPrefix('api');
  app.use(requestLog, helmet(), cookieParser());
  app.use((request: Request, response: Response, next: NextFunction) => {
    response.set('Cache-Control', 'no-store');
    const webhook = request.method === 'POST' && request.path === '/api/hooks/github';
    if (!webhook && request.method !== 'GET' && request.get('origin') !== origin) {
      return response.sendStatus(403);
    }
    next();
  });
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  return app;
}
