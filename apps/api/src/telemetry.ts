import { DeploymentStatus, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { NextFunction, Request, Response } from 'express';

type Service = 'api' | 'worker';
const counts = new Map(['2xx', '3xx', '4xx', '5xx'].map(label => [label, 0]));
const directory = join(__dirname, '../../../.metrics');

export function log(service: Service, event: string, fields: Record<string, string | number> = {}, level = 'info') {
  console.log(JSON.stringify({ timestamp: new Date().toISOString(), service, level, event, ...fields }));
}

export function requestLog(request: Request, response: Response, next: NextFunction) {
  const requestId = randomUUID();
  const started = performance.now();
  response.set('X-Request-Id', requestId);
  response.once('close', () => {
    const status = response.writableFinished ? response.statusCode : 499;
    const label = `${Math.floor(status / 100)}xx`;
    if (counts.has(label)) counts.set(label, counts.get(label)! + 1);
    log('api', 'http.request', { requestId, method: request.method, status,
      route: request.route?.path ?? 'unmatched', durationMs: Math.round(performance.now() - started) }, status >= 500 ? 'error' : 'info');
  });
  next();
}

export async function snapshot(service: Service, db: PrismaClient) {
  const lines = [`deploydeck_heartbeat_seconds{service="${service}"} ${Math.floor(Date.now() / 1000)}`];
  if (service === 'api') {
    const states = await db.deployment.groupBy({ by: ['status'], _count: true });
    for (const status of Object.values(DeploymentStatus)) {
      lines.push(`deploydeck_deployments{status="${status}"} ${states.find(row => row.status === status)?._count ?? 0}`);
    }
    const { _sum } = await db.deployment.aggregate({
      where: { status: 'RUNNING', sampledAt: { gte: new Date(Date.now() - 30000) } },
      _sum: { cpuPercent: true, memoryMiB: true },
    });
    if (_sum.cpuPercent !== null) lines.push(`deploydeck_cpu_cores ${_sum.cpuPercent / 100}`);
    if (_sum.memoryMiB !== null) lines.push(`deploydeck_memory_bytes ${Math.round(_sum.memoryMiB * 1048576)}`);
    lines.push('# TYPE deploydeck_http_requests_total counter');
    for (const [label, count] of counts) lines.push(`deploydeck_http_requests_total{class="${label}"} ${count}`);
  }
  return lines.join('\n') + '\n';
}

export function publisher(service: Service, db: PrismaClient) {
  let publishing = false;
  return async () => {
    if (process.env.MONITORING_ENABLED !== 'true' || publishing) return;
    publishing = true;
    try {
      const content = await snapshot(service, db);
      await mkdir(directory, { recursive: true });
      const file = join(directory, `${service}.prom`);
      await writeFile(`${file}.tmp`, content);
      await rename(`${file}.tmp`, file);
    } catch {
      log(service, 'metrics.publish_failed', {}, 'error');
    } finally {
      publishing = false;
    }
  };
}
