import { createApp } from './app';

async function bootstrap() {
  const app = await createApp();
  app.enableShutdownHooks();
  await app.listen(3100, '127.0.0.1');
}

void bootstrap();
