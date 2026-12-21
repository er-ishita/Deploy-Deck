import 'reflect-metadata';
import { Controller, Get, Module, ValidationPipe } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import type { Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import { AuthController, SessionGuard, WorkspaceController } from './auth';
import { Database } from './database';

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
  controllers: [AuthController, WorkspaceController, HealthController],
  providers: [Database, SessionGuard, { provide: APP_GUARD, useClass: ThrottlerGuard }],
})
class AppModule {}

export async function createApp() {
  const origin = process.env.WEB_ORIGIN;
  if (!origin) throw new Error('WEB_ORIGIN is required');
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api');
  app.use(helmet(), cookieParser());
  app.use((request: Request, response: Response, next: NextFunction) => {
    response.set('Cache-Control', 'no-store');
    if (request.method !== 'GET' && request.get('origin') !== origin) {
      return response.sendStatus(403);
    }
    next();
  });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
  return app;
}
