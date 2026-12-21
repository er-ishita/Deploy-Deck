import { setTimeout as delay } from 'node:timers/promises';

const deadline = Date.now() + 90000;
while (true) {
  if (Date.now() >= deadline) {
    throw new Error('API not ready. Check the Nest logs and PostgreSQL connection.');
  }
  try {
    const response = await fetch('http://127.0.0.1:3100/api/health', {
      signal: AbortSignal.timeout(3000),
    });
    if (response.ok && (await response.json()).status === 'ok') break;
    await delay(4000);
  } catch {
    await delay(750);
  }
}
