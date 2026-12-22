import { Deployment, DeploymentSecret } from '@prisma/client';
import { execFile } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { get } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
export type Release = Deployment & { secrets: DeploymentSecret[] };
export class RunnerError extends Error {}

export function approved(release: Deployment) {
  const { source, commitSha, runtime } = release;
  const sources = (process.env.APPROVED_SOURCES ?? '').split(',').map(item => item.trim().toLowerCase());
  return /^[\w-]+\/[\w.-]+$/.test(source) && /^[a-f0-9]{40}$/.test(commitSha) &&
    ['node', 'static'].includes(runtime) && sources.includes(`${source}@${commitSha}:${runtime}`.toLowerCase());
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

export async function build(release: Release, progress?: (log: string) => Promise<void>) {
  if (!approved(release)) throw new RunnerError('Source not approved. Ask the operator to review this commit and runtime.');
  const folder = await mkdtemp(join(tmpdir(), 'deploydeck-build-'));
  try {
    const git = (args: string[]) => execute('git', args, {
      cwd: folder, windowsHide: true, timeout: 60000, maxBuffer: 2 * 1024 * 1024,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(folder, 'empty-config'), GIT_ALLOW_PROTOCOL: 'https' },
    });
    const url = `https://github.com/${release.source}.git`;
    await git(['init', '--bare', 'repo']);
    await git(['--git-dir=repo', 'remote', 'add', 'origin', url]);
    await git(['--git-dir=repo', 'config', 'http.followRedirects', 'false']);
    const revision = release.rollbackOf ? release.commitSha : `refs/heads/${release.branch}`;
    await git(['--git-dir=repo', 'fetch', '--filter=blob:none', '--no-tags', '--depth=1', 'origin', revision]);
    const head = await git(['--git-dir=repo', 'rev-parse', 'FETCH_HEAD']);
    if (head.stdout.trim() !== release.commitSha) throw new RunnerError('Branch moved. Queue a new deployment.');
    const node = release.runtime === 'node';
    const { entry, content } = await readEntry(git, node);
    const context = join(folder, 'context');
    await mkdir(context);
    await writeFile(join(context, entry), content);
    const base = node ? 'node:24-alpine' : 'busybox:1.37';
    const command = node ? ['node', 'server.js'] : ['httpd', '-f', '-v', '-p', '8080'];
    await writeFile(join(context, 'Dockerfile'), [
      `FROM ${base}`, 'WORKDIR /app', `COPY ${entry} .`, 'USER 65532:65532', `CMD ${JSON.stringify(command)}`, '',
    ].join('\n'));
    const image = name(release.id);
    const task = docker(['build', '--network=none', '--progress=plain', '-t', image, context], 180000);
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
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export async function start(release: Release, digest: string) {
  const image = name(release.id);
  const folder = await mkdtemp(join(tmpdir(), 'deploydeck-run-'));
  try {
    const file = join(folder, 'runtime.env');
    await writeFile(file, variables(release).map(({ key, value }) => `${key}=${value}`).join('\n'), { mode: 0o600 });
    await docker(['run', '-d', '--name', image, '--label', `deploydeck.id=${release.id}`,
      '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=65532:65532',
      '--cpus=0.5', '--memory=256m', '--memory-swap=256m', '--pids-limit=64', '--tmpfs=/tmp:rw,noexec,nosuid,size=16m',
      '--log-driver=local', '--log-opt=max-size=1m', '--log-opt=max-file=2', '--env-file', file,
      '--env=PORT=8080', '--network=deploydeck-apps', digest]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export function probe(id: string) {
  return new Promise<boolean | null>(resolve => {
    const request = get('http://127.0.0.1:5187/', {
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
  const state = await docker(['ps', '-a', '--filter', `label=deploydeck.id=${release.id}`, '--format={{.Names}} {{.State}}']);
  if (!state.stdout.startsWith(`${image} `)) return { running: false, log: release.runtimeLog };
  const logs = await docker(['logs', '--tail=80', image]).catch(() => null);
  let log = logs ? `${logs.stdout}${logs.stderr}` : 'Log output exceeded the capture limit.';
  for (const { value } of variables(release)) log = log.replaceAll(value, '[redacted]');
  return { running: state.stdout.trim() === `${image} running`, log: log.slice(-8192) };
}

export function parseStats(line: string) {
  const match = /^deploydeck-([a-f0-9-]{36})\s+([\d.]+)%\s+([\d.]+)(B|KiB|MiB|GiB)\s+\//.exec(line);
  if (!match) return null;
  const cpuPercent = Number(match[2]);
  const memoryMiB = Number(match[3]) * 1024 ** (['B', 'KiB', 'MiB', 'GiB'].indexOf(match[4]) - 2);
  if (!Number.isFinite(cpuPercent) || !Number.isFinite(memoryMiB)) return null;
  return { id: match[1], cpuPercent, memoryMiB };
}

export async function sample(ids: string[]) {
  if (!ids.length) return [];
  const result = await docker(['stats', '--no-stream', '--format={{.Name}} {{.CPUPerc}} {{.MemUsage}}', ...ids.map(name)], 10000);
  return result.stdout.split(/\r?\n/).map(parseStats).filter(item => item !== null);
}

export async function cleanup(id: string) {
  const image = name(id);
  const containers = await docker(['ps', '-aq', '--filter', `label=deploydeck.id=${id}`]);
  if (containers.stdout.trim()) await docker(['rm', '-f', image]);
  await docker(['image', 'rm', image]).catch(() => undefined);
}
