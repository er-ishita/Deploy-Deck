import { PrismaClient } from '@prisma/client';
import { log, publisher } from './telemetry';
import { Queue, Worker } from 'bullmq';
import { setTimeout as delay } from 'node:timers/promises';
import { approved, build, cleanup, inspect, probe, Release, RunnerError, sample, start } from './runner';

const db = new PrismaClient();
const publish = publisher('worker', db);
const connection = { host: '127.0.0.1', port: 56379 };
const queue = new Queue('deploydeck', { connection });
let stopping = false;

async function finish(id: string, status: 'FAILED' | 'STOPPED', message: string, runtimeLog = '') {
  await db.$transaction([
    db.deployment.update({ where: { id }, data: {
      status, port: null, stopRequested: false,
      ...(status === 'FAILED' ? { buildLog: message } : {}), runtimeLog,
    } }),
    db.deploymentSecret.deleteMany({ where: { deploymentId: id, deployment: { readyAt: null } } }),
  ]);
  log('worker', 'deployment.finished', { id, status }, status === 'FAILED' ? 'error' : 'info');
}

async function deploy(id: string) {
  const claim = await db.deployment.updateMany({ where: { id, status: 'QUEUED', stopRequested: false },
    data: { status: 'BUILDING', buildLog: 'Checking approval and cloning the pinned revision.' } });
  if (!claim.count) {
    const previous = await db.deployment.findUnique({ where: { id } });
    if (previous && ['BUILDING', 'STARTING'].includes(previous.status)) {
      await cleanup(id);
      await finish(id, 'FAILED', 'Worker interrupted. Queue a new deployment.');
    }
    return;
  }
  const release = await db.deployment.findUniqueOrThrow({ where: { id }, include: { secrets: true } });
  log('worker', 'deployment.building', { id });
  await db.build.create({ data: { deploymentId: id } });
  let phase = 'Clone or image build';
  try {
    const image = await build(release, async buildLog => {
      await db.deployment.updateMany({ where: { id, status: 'BUILDING' }, data: { buildLog } });
    });
    await db.deployment.update({ where: { id }, data: {
      status: 'STARTING', buildLog: image.log,
      build: { update: { succeeded: true, imageDigest: image.digest, finishedAt: new Date() } },
    } });
    phase = 'Container startup';
    await start(release, image);
    for (let attempt = 0; attempt < 10; attempt++) {
      if (await probe(id, image.healthPath) && (release.runtime !== 'fullstack' || await probe(id))) {
        const readyAt = new Date();
        await db.$transaction([
          db.deployment.updateMany({ where: { environmentId: release.environmentId, status: 'RUNNING' },
            data: { stopRequested: true } }),
          db.deployment.update({ where: { id }, data: { status: 'RUNNING', readyAt, checkedAt: readyAt } }),
        ]);
        log('worker', 'deployment.ready', { id });
        return;
      }
      await delay(1000);
    }
    const state = await inspect(release);
    await cleanup(id);
    await finish(id, 'FAILED', `HTTP readiness failed. Check GET ${state.healthPath} and the proxy.`, state.log);
  } catch (error) {
    const message = error instanceof RunnerError ? error.message : `${phase} failed. Check Git, Docker and runner configuration.`;
    await db.build.updateMany({ where: { deploymentId: id, finishedAt: null }, data: { succeeded: false, finishedAt: new Date() } });
    if (approved(release)) await cleanup(id);
    await finish(id, 'FAILED', message);
  }
}

async function monitor(release: Release) {
  if (release.stopRequested) {
    await cleanup(release.id);
    await finish(release.id, 'STOPPED', '', release.runtimeLog);
    return;
  }
  const state = await inspect(release);
  if (!state.running) {
    await cleanup(release.id);
    await finish(release.id, 'FAILED', 'Container exited.', state.log);
  } else {
    const healthy = await probe(release.id, state.healthPath) && (release.runtime !== 'fullstack' || await probe(release.id));
    if (healthy === null) return;
    const failures = healthy ? 0 : release.failures + 1;
    await db.deployment.update({ where: { id: release.id }, data: {
      runtimeLog: state.log, checkedAt: new Date(), failures,
    } });
    if (failures >= 3) {
      await cleanup(release.id);
      await finish(release.id, 'FAILED', 'Three consecutive HTTP health checks failed.', state.log);
    }
  }
}

const worker = new Worker('deploydeck', job => deploy(job.id!), { connection, concurrency: 1, autorun: false });
let lastError = 0;
function report() {
  if (Date.now() - lastError < 10000) return;
  lastError = Date.now();
  log('worker', 'queue.error', {}, 'error');
}
worker.on('error', report);
queue.on('error', report);
worker.on('failed', job => log('worker', 'job.interrupted', { id: job?.id ?? 'unknown' }, 'error'));

async function collectMetrics() {
  const running = await db.deployment.findMany({ where: { status: 'RUNNING', stopRequested: false }, select: { id: true, runtime: true } });
  const samples = await sample(running);
  const sampledAt = new Date();
  for (const { id, cpuPercent, memoryMiB } of samples) {
    await db.deployment.updateMany({ where: { id, status: 'RUNNING' }, data: { cpuPercent, memoryMiB, sampledAt } });
  }
}

async function reconcile() {
  const pending = await db.deployment.findMany({
    where: { status: { in: ['QUEUED', 'BUILDING', 'STARTING'] } },
    select: { id: true }, orderBy: { createdAt: 'asc' }, take: 50,
  });
  for (const { id } of pending) {
    await queue.add('deploy', {}, { jobId: id, removeOnComplete: true, removeOnFail: true });
  }
  const running = await db.deployment.findMany({ where: { status: 'RUNNING' }, include: { secrets: true } });
  for (const release of running) {
    await monitor(release).catch(() => log('worker', 'deployment.inspect_failed', { id: release.id }, 'error'));
  }
}

async function main() {
  await queue.waitUntilReady();
  void worker.run().catch(report);
  log('worker', 'worker.ready');
  let sampling: Promise<void> | undefined;
  while (!stopping) {
    await reconcile().then(publish).catch(() => log('worker', 'reconcile.failed', {}, 'error'));
    sampling ??= collectMetrics().catch(() => log('worker', 'metrics.unavailable', {}, 'error')).finally(() => { sampling = undefined; });
    await delay(4000);
  }
  await sampling;
  await worker.close();
  await queue.close();
  await db.$disconnect();
}

process.once('SIGINT', () => { stopping = true; });
process.once('SIGTERM', () => { stopping = true; });
void main();
