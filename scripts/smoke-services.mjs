import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { servicePlan } from '../apps/api/dist/templates.js';
import { buildServices, start, inspect, probe, cleanup, sample } from '../apps/api/dist/runner.js';

const folder = await mkdtemp(join(tmpdir(), 'deck-smoke-'));
const release = { id: randomUUID(), runtime: 'fullstack', secrets: [] };
const source = {
  'frontend/package.json': JSON.stringify({ name: 'deck-smoke', private: true, dependencies: { vite: '7.3.8' } }),
  'frontend/index.html': '<main>DeployDeck smoke test</main><script type="module" src="/main.js"></script>',
  'frontend/main.js': 'console.log("http://127.0.0.1:8000/api")',
  'requirements.txt': 'fastapi\nuvicorn\n',
  'main.py': `from pathlib import Path
from fastapi import FastAPI
Path('result.csv').write_text('ok')
app = FastAPI()
@app.get('/api/ready')
def ready():
    return {'ok': True}
`,
};
function read(path) {
  return new Promise((resolve, reject) => {
    get('http://127.0.0.1:5187/', { path, headers: { host: `${release.id}.localhost:5187` } }, response => {
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve(body));
    }).on('error', reject);
  });
}
try {
  const frontend = join(folder, 'frontend');
  await mkdir(frontend);
  for (const [path, content] of Object.entries(source)) await writeFile(join(folder, path), content);
  execFileSync(process.execPath, [process.env.npm_execpath, 'install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: frontend });
  execFileSync('tar', ['-cf', 'source.tar', 'frontend', 'requirements.txt', 'main.py'], { cwd: folder });
  const plan = servicePlan(release.runtime, new Set([...Object.keys(source), 'frontend/package-lock.json']), '{"healthPath":"/api/ready"}');
  const built = await buildServices(folder, `deploydeck-${release.id}`, release.runtime, plan);
  await start(release, built);
  for (let attempt = 0; attempt < 15 && !await probe(release.id, plan.healthPath); attempt++) await delay(1000);
  const state = await inspect(release);
  assert.equal(state.running, true, state.log);
  assert.equal(state.healthPath, plan.healthPath);
  assert.equal(await probe(release.id), true, state.log);
  assert.equal(await probe(release.id, plan.healthPath), true, state.log);
  assert.equal(await probe(release.id, '/api/missing'), false);
  const html = await read('/');
  const script = await read(html.match(/src="(\/assets\/[^" ]+\.js)"/)[1]);
  assert.match(script, /["']\/api["']/);
  assert.doesNotMatch(script, /127\.0\.0\.1:8000/);
  assert.deepEqual(JSON.parse(await read(plan.healthPath)), { ok: true });
  assert.equal((await sample([release])).length, 1);
  console.log('Frontend, API, custom readiness, API 404 and combined metrics passed.');
} finally {
  await cleanup(release.id);
  await rm(folder, { recursive: true, force: true });
}
