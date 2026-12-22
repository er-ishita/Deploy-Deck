import { Deployment, DeploymentSecret } from '@prisma/client';
import { execFile } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { get } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { runtimes } from './runtimes';
import { pythonTemplate, RunnerError, servicePlan, webProxy, webTemplate } from './templates';
export { RunnerError } from './templates';

const execute = promisify(execFile);
export type Release = Deployment & { secrets: DeploymentSecret[] };

export function approved(release: Deployment) {
  const { source, commitSha, runtime } = release;
  const sources = (process.env.APPROVED_SOURCES ?? '').split(',').map(item => item.trim().toLowerCase());
  return /^[\w-]+\/[\w.-]+$/.test(source) && /^[a-f0-9]{40}$/.test(commitSha) &&
    runtimes.some(value => value === runtime) && sources.includes(`${source}@${commitSha}:${runtime}`.toLowerCase());
}

function variables(release: Release) {
  return release.secrets.map(({ key, ciphertext }) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) || /^(PORT$|PATH$|NODE_OPTIONS$|NODE_PATH$|LD_)/i.test(key)) {
      throw new RunnerError('Invalid or reserved runtime variable name.');
    }
    const bytes = Buffer.from(ciphertext);
    const secret = Buffer.from(process.env.VARIABLE_KEY ?? '', 'hex');
    const cipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(12, 28));
    cipher.setAAD(Buffer.from(`${release.environmentId}:${key}`));
    const value = Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
    if (/[\r\n\0]/.test(value)) throw new RunnerError('Only single-line values are supported.');
    return { key, value };
  });
}

function docker(args: string[], timeout = 20000) {
  return execute('docker', args, { windowsHide: true, timeout, maxBuffer: 1024 * 1024 });
}

function name(id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new RunnerError('Invalid deployment ID.');
  return `deploydeck-${id}`;
}

export async function readEntry(git: (args: string[]) => Promise<{ stdout: string }>, node: boolean) {
  const entry = node ? 'server.js' : 'index.html';
  const listing = await git(['--git-dir=repo', 'ls-tree', 'FETCH_HEAD', '--', entry]);
  if (!listing.stdout) {
    const requirement = node ? 'Node requires a standalone server.js using built-in modules.' :
      'Static requires a standalone index.html. Nested frontends and projects requiring a build are not supported.';
    throw new RunnerError(`Missing ${entry} at the repository root. ${requirement}`);
  }
  if (!/^100(644|755) blob /.test(listing.stdout)) throw new RunnerError(`Root ${entry} must be a regular file.`);
  try {
    const file = await git(['--git-dir=repo', 'show', `FETCH_HEAD:${entry}`]);
    return { entry, content: file.stdout };
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new RunnerError(`Root ${entry} exceeds the 2 MiB limit.`);
    }
    throw new RunnerError(`Git could not read root ${entry}. Check repository access and connectivity.`);
  }
}

type Built = { digest: string; backend?: string; healthPath?: string; log: string };
export async function build(release: Release, progress?: (log: string) => Promise<void>): Promise<Built> {
  if (!approved(release)) throw new RunnerError('Source not approved. Ask the operator to review this commit and runtime.');
  const folder = await mkdtemp(join(tmpdir(), 'deploydeck-build-'));
  try {
    const settings = {
      cwd: folder, windowsHide: true, timeout: 60000, maxBuffer: 2 * 1024 * 1024,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(folder, 'empty-config'), GIT_ALLOW_PROTOCOL: 'https' },
    };
    const git = (args: string[]) => execute('git', args, settings);
    const url = `https://github.com/${release.source}.git`;
    await git(['init', '--bare', 'repo']);
    await git(['--git-dir=repo', 'remote', 'add', 'origin', url]);
    await git(['--git-dir=repo', 'config', 'http.followRedirects', 'false']);
    const revision = release.rollbackOf ? release.commitSha : `refs/heads/${release.branch}`;
    await git(['--git-dir=repo', 'fetch', '--filter=blob:none', '--no-tags', '--depth=1', 'origin', revision]);
    const head = await git(['--git-dir=repo', 'rev-parse', 'FETCH_HEAD']);
    if (head.stdout.trim() !== release.commitSha) throw new RunnerError('Branch moved. Queue a new deployment.');
    const context = join(folder, 'context');
    await mkdir(context);
    const image = name(release.id);
    if (!['node', 'static'].includes(release.runtime)) {
      const listing = await git(['--git-dir=repo', 'ls-tree', '-rz', 'FETCH_HEAD']);
      const files = new Set<string>();
      for (const line of listing.stdout.split('\0').filter(Boolean)) {
        if (!/^100(644|755) blob /.test(line)) throw new RunnerError('Symlinks and submodules are not supported.');
        files.add(line.slice(line.indexOf('\t') + 1));
      }
      const manifest = files.has('deploydeck.json') ? (await git(['--git-dir=repo', 'show', 'FETCH_HEAD:deploydeck.json'])).stdout : undefined;
      const plan = servicePlan(release.runtime, files, manifest, release.backendUrl);
      const archive = await execute('git', ['--git-dir=repo', 'archive', '--format=tar', 'FETCH_HEAD', '--', '.',
        ':(exclude,glob)**/.env*', ':(exclude,glob)**/.npmrc', ':(exclude,glob)**/node_modules/**'],
      { ...settings, encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, timeout: 180000 }).catch(() => {
        throw new RunnerError('Cannot export the approved source. Check Git connectivity and the 32 MiB archive limit.');
      });
      await writeFile(join(context, 'source.tar'), archive.stdout);
      return await buildServices(context, image, release.runtime, plan, progress);
    }
    const node = release.runtime === 'node';
    const { entry, content } = await readEntry(git, node);
    await writeFile(join(context, entry), content);
    const base = node ? 'node:24-alpine' : 'busybox:1.37';
    const command = node ? ['node', 'server.js'] : ['httpd', '-f', '-v', '-p', '8080'];
    await writeFile(join(context, 'Dockerfile'), [
      `FROM ${base}`, 'WORKDIR /app', `COPY ${entry} .`, 'USER 65532:65532', `CMD ${JSON.stringify(command)}`, '',
    ].join('\n'));
    return await buildImage(context, image, false, progress);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export async function buildServices(context: string, image: string, runtime: string, plan: ReturnType<typeof servicePlan>, progress?: (log: string) => Promise<void>) {
  let backend;
  if (runtime !== 'vite') {
    await writeFile(join(context, 'Dockerfile'), pythonTemplate(plan));
    backend = await buildImage(context, plan.combined ? `${image}-api` : image, true, progress);
    if (!plan.combined) return { ...backend, healthPath: plan.healthPath };
  }
  await writeFile(join(context, 'Dockerfile'), webTemplate(plan));
  await writeFile(join(context, 'nginx.conf'), webProxy(plan.combined, plan.backendUrl));
  const web = await buildImage(context, image, true, progress);
  return { ...web, backend: backend?.digest, healthPath: plan.healthPath,
    log: backend ? `API: ${backend.log.slice(-3800)}\nWeb: ${web.log.slice(-4200)}` : web.log };
}

async function buildImage(context: string, image: string, dependencies: boolean, progress?: (log: string) => Promise<void>) {
    const task = docker(['build', ...(dependencies ? [] : ['--network=none']), '--progress=plain', '-t', image, context], dependencies ? 600000 : 180000);
    let output = '';
    let sent = '';
    let writing = false;
    const capture = (chunk: string) => { output = (output + chunk).slice(-8192); };
    task.child.stdout?.setEncoding('utf8').on('data', capture);
    task.child.stderr?.setEncoding('utf8').on('data', capture);
    const timer = setInterval(() => {
      if (!progress || writing || sent === output) return;
      sent = output;
      writing = true;
      void progress(sent).catch(() => {}).finally(() => { writing = false; });
    }, 750);
    try {
      await task;
    } catch {
      throw new RunnerError(`Image build failed.\n${output}`);
    } finally {
      clearInterval(timer);
    }
    const digest = await docker(['image', 'inspect', '--format={{.Id}}', image]);
    return { digest: digest.stdout.trim(), log: output };
}

export async function start(release: Release, built: Built) {
  const image = name(release.id);
  const folder = await mkdtemp(join(tmpdir(), 'deploydeck-run-'));
  try {
    const file = join(folder, 'runtime.env');
    await writeFile(file, variables(release).map(({ key, value }) => `${key}=${value}`).join('\n'), { mode: 0o600 });
    const limits = ['--label', `deploydeck.id=${release.id}`,
      '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=65532:65532',
      '--cpus=0.5', '--memory=256m', '--memory-swap=256m', '--pids-limit=64',
      `--tmpfs=/tmp:rw,noexec,nosuid,size=${['fastapi', 'fullstack'].includes(release.runtime) ? 64 : 16}m`,
      '--log-driver=local', '--log-opt=max-size=1m', '--log-opt=max-file=2'];
    await docker(['run', '-d', '--name', image, ...limits, '--label', `deploydeck.health=${built.healthPath ?? '/'}`,
      ...(built.backend ? [] : ['--env-file', file]), '--env=PORT=8080', '--network=deploydeck-apps', built.digest]);
    if (built.backend) await docker(['run', '-d', '--name', `${image}-api`, ...limits, '--env-file', file,
      '--env=PORT=8000', `--network=container:${image}`, built.backend]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export function probe(id: string, path = '/') {
  return new Promise<boolean | null>(resolve => {
    const request = get('http://127.0.0.1:5187/', { path,
      headers: { host: `${id}.localhost:5187` }, signal: AbortSignal.timeout(2000),
    }, response => {
      const status = response.statusCode ?? 0;
      resolve(status >= 200 && status < 400);
      response.destroy();
    });
    request.on('error', error => resolve('code' in error && error.code === 'ECONNREFUSED' ? null : false));
  });
}

export async function inspect(release: Release) {
  const image = name(release.id);
  const state = await docker(['ps', '-a', '--filter', `label=deploydeck.id=${release.id}`, '--format={{.Names}} {{.State}} {{.Label "deploydeck.health"}}']);
  const lines = state.stdout.trim().split(/\r?\n/);
  const services = release.runtime === 'fullstack' ? [image, `${image}-api`] : [image];
  const running = services.every(service => lines.some(line => line === `${service} running` || line.startsWith(`${service} running `)));
  const healthPath = lines.find(line => line.startsWith(`${image} `))?.split(' ')[2] || '/';
  const output = await Promise.all(services.map(async service => {
    const logs = await docker(['logs', '--tail=80', service]).catch(() => null);
    return logs ? `${logs.stdout}${logs.stderr}` : 'Logs unavailable.';
  }));
  let log = output.length === 1 ? output[0] : `Web: ${output[0].slice(-4000)}\nAPI: ${output[1].slice(-4000)}`;
  for (const { value } of variables(release)) log = log.replaceAll(value, '[redacted]');
  return { running, healthPath, log: log.slice(-8192) };
}

export function parseStats(line: string) {
  const match = /^deploydeck-([a-f0-9-]{36})\s+([\d.]+)%\s+([\d.]+)(B|KiB|MiB|GiB)\s+\//.exec(line);
  if (!match) return null;
  const cpuPercent = Number(match[2]);
  const memoryMiB = Number(match[3]) * 1024 ** (['B', 'KiB', 'MiB', 'GiB'].indexOf(match[4]) - 2);
  if (!Number.isFinite(cpuPercent) || !Number.isFinite(memoryMiB)) return null;
  return { id: match[1], cpuPercent, memoryMiB };
}

export async function sample(releases: { id: string; runtime: string }[]) {
  if (!releases.length) return [];
  const names = releases.flatMap(({ id, runtime }) => runtime === 'fullstack' ? [name(id), `${name(id)}-api`] : [name(id)]);
  const result = await docker(['stats', '--no-stream', '--format={{.Name}} {{.CPUPerc}} {{.MemUsage}}', ...names], 10000);
  const samples = result.stdout.split(/\r?\n/).map(line => parseStats(line.replace('-api ', ' '))).filter(item => item !== null);
  return releases.flatMap(({ id, runtime }) => {
    const parts = samples.filter(item => item.id === id);
    if (parts.length !== (runtime === 'fullstack' ? 2 : 1)) return [];
    return [parts.reduce((sum, item) => ({ id, cpuPercent: sum.cpuPercent + item.cpuPercent, memoryMiB: sum.memoryMiB + item.memoryMiB }))];
  });
}

export async function cleanup(id: string) {
  const image = name(id);
  const containers = await docker(['ps', '-a', '--filter', `label=deploydeck.id=${id}`, '--format={{.Names}}']);
  for (const service of [`${image}-api`, image]) {
    if (containers.stdout.split(/\r?\n/).includes(service)) await docker(['rm', '-f', service]);
    await docker(['image', 'rm', service]).catch(() => undefined);
  }
}
