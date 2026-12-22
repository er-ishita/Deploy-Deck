import { createApp } from './app';
import { Database } from './database';
import { publisher } from './telemetry';

async function bootstrap() {
  const app = await createApp();
  app.enableShutdownHooks();
  await app.listen(3100, '127.0.0.1');
  const publish = publisher('api', app.get(Database));
  void publish();
  setInterval(publish, 10000).unref();
}

void bootstrap();
