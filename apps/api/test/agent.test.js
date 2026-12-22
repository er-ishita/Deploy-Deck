const { execFileSync } = require('node:child_process');
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

test('previews all providers offline without changing the build or accepting an invalid destination', () => {
  const folder = mkdtempSync(join(tmpdir(), 'deploydeck-agent-test-'));
  const agent = require.resolve('../../web/public/deploydeck-agent.mjs');
  const run = (provider, destination) => {
    writeFileSync(join(folder, 'deploydeck-plan.json'), JSON.stringify({
      provider, destination, backendUrl: 'https://api.example.com/api', customDomain: 'app.example.com',
    }));
    return execFileSync(process.execPath, [agent], { cwd: folder, encoding: 'utf8', stdio: 'pipe' });
  };
  try {
    mkdirSync(join(folder, 'dist'));
    const index = join(folder, 'dist/index.html');
    writeFileSync(index, 'http://localhost:8000/api');
    for (const [provider, command] of [['firebase', 'firebase deploy'], ['s3', 'aws s3 sync'], ['render', 'render deploys create'], ['railway', 'railway up']]) {
      const output = run(provider, 'srv-testapp');
      expect(output).toContain(command);
      expect(output).toContain('Offline preview only');
    }
    expect(readFileSync(index, 'utf8')).toBe('http://localhost:8000/api');
    expect(() => run('s3', '--invalid')).toThrow('Invalid provider or destination');
    writeFileSync(join(folder, 'dist/.env'), 'private');
    expect(() => run('firebase', 'example-host')).toThrow('Unexpected file');
  } finally { rmSync(folder, { recursive: true, force: true }); }
}, 20000);
