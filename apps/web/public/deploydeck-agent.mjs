import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';

const plan = JSON.parse(await readFile('deploydeck-plan.json', 'utf8'));
const { provider, destination, backendUrl, customDomain } = plan;
const targets = {
  s3: /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/,
  firebase: /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/,
  railway: /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/,
  render: /^srv-[a-z0-9]+$/,
};
if (typeof provider !== 'string' || !Object.hasOwn(targets, provider) || typeof destination !== 'string' ||
    !targets[provider].test(destination)) throw new Error('Invalid provider or destination. Review the saved plan.');
if (typeof backendUrl !== 'string' || (backendUrl && !/^https:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,63}(\/[a-zA-Z0-9._~-]+)*$/.test(backendUrl))) {
  throw new Error('Expected an HTTPS API base without credentials, query or fragment.');
}
if (typeof customDomain !== 'string' || !/^[a-zA-Z0-9.-]*$/.test(customDomain)) throw new Error('Invalid domain.');
const commands = {
  s3: ['aws', 's3', 'sync', 'site', `s3://${destination}/`, '--no-follow-symlinks'],
  firebase: ['firebase', 'deploy', '--only', 'hosting', '--project', destination, '--config', 'firebase.json'],
  railway: ['railway', 'up', 'site', '--path-as-root', '--service', destination],
  render: ['render', 'deploys', 'create', destination, '--wait'],
};
const instructions = {
  s3: 'Use a private bucket with CloudFront origin access, an HTTPS certificate and a DNS alias. Configure index.html and SPA fallback.',
  firebase: 'Use Hosting > Add custom domain and verify the displayed DNS records. This does not deploy Firestore data or rules.',
  railway: 'Use a Railway Website service. Link the correct project and environment in the working folder. Add your domain in Networking.',
  render: 'Use an existing Git-linked Render service. This publishes its configured branch, not dist. Set VITE_API_URL in Render, then verify Custom Domains.',
};
const publish = process.argv.length === 3 && process.argv[2] === '--publish';
const workspace = await mkdtemp(join(tmpdir(), 'deploydeck-publish-'));
let count = 0;
let bytes = 0;
let connected = false;
async function stage(source, output) {
  const stat = await lstat(source);
  if (stat.isSymbolicLink()) throw new Error('Symlinks are not allowed in dist.');
  if (stat.isDirectory()) {
    await mkdir(output);
    for (const name of await readdir(source)) {
      if (name.startsWith('.') || /^(node_modules|package(-lock)?\.json|Dockerfile|firebase\.json)$|\.(pem|key|map|p12|env)$/i.test(name)) {
        throw new Error(`Unexpected file in public build: ${name}. Review dist before publishing.`);
      }
      await stage(join(source, name), join(output, name));
    }
    return;
  }
  if (!stat.isFile() || ++count > 10000 || (bytes += stat.size) > 256 * 1024 * 1024) throw new Error('Expected a static build under 256 MiB and 10,000 files.');
  let data = await readFile(source);
  if (backendUrl && /\.(html|m?js)$/i.test(source)) {
    data = data.toString('utf8').replaceAll('http://localhost:8000/api', backendUrl).replaceAll('http://127.0.0.1:8000/api', backendUrl);
    connected ||= data.includes(backendUrl);
  }
  await writeFile(output, data);
}

try {
  const [cli, ...args] = commands[provider];
  console.log(`Target: ${provider} / ${destination}\nDomain: ${customDomain || 'provider default'}\n${instructions[provider]}`);
  if (backendUrl) console.log(`Public API: ${backendUrl}. Allow the deployed origin in the API's CORS settings.`);
  if (provider !== 'render') {
    const site = join(workspace, 'site');
    await stage('dist', site);
    if (!(await lstat(join(site, 'index.html'))).isFile()) throw new Error('Missing dist/index.html.');
    console.log(`Reviewed build: ${count} files, ${bytes} bytes. Only the staged copy is published.`);
    if (backendUrl && !connected) throw new Error('No API base found. Rebuild with VITE_API_URL set and read import.meta.env.VITE_API_URL in the app.');
    if (provider === 'firebase') await writeFile(join(workspace, 'firebase.json'), JSON.stringify({
      hosting: { public: 'site', rewrites: [{ source: '**', destination: '/index.html' }] },
    }));
  }
  console.log(`Command: ${[cli, ...args].join(' ')}`);
  if (!publish) console.log('Offline preview only. Verify files and CLI account before running with --publish.');
  else {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    let confirmation;
    try { confirmation = await prompt.question(`Publishing can replace live content and incur costs. Type ${destination} to publish: `); }
    finally { prompt.close(); }
    if (confirmation !== destination) throw new Error('Cancelled without publishing.');
    const cwd = provider === 'railway' ? process.cwd() : workspace;
    if (provider === 'railway') args[1] = join(workspace, 'site');
    if (process.platform === 'win32' && ['firebase', 'railway'].includes(cli)) {
      const command = cli === 'firebase' ? 'firebase.cmd deploy --only hosting --project $env:DECK_TARGET --config firebase.json' :
        'railway up $env:DECK_SITE --path-as-root --service $env:DECK_TARGET';
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
        cwd, stdio: 'inherit', env: { ...process.env, DECK_TARGET: destination, DECK_SITE: join(workspace, 'site') },
      });
    } else execFileSync(cli, args, { cwd, stdio: 'inherit' });
  }
} finally {
  await rm(workspace, { recursive: true, force: true });
}
