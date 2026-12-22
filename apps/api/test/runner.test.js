const { readEntry } = require('../dist/runner');
const { detect } = require('../dist/runtimes');
const { servicePlan, webTemplate, pythonTemplate, webProxy } = require('../dist/templates');

const files = new Set(['frontend/package.json', 'frontend/package-lock.json', 'frontend/index.html', 'requirements.txt', 'backend/app.py']);

test('detects the SmartAlloc layout and routes API calls to the loopback service', () => {
  expect(detect(files)).toMatchObject({ runtime: 'fullstack', webRoot: 'frontend', apiRoot: '.' });
  const plan = servicePlan('fullstack', files);
  expect(plan).toMatchObject({ module: 'backend.app', healthPath: '/api/health' });
  expect(pythonTemplate(plan)).toContain('127.0.0.1');
  expect(webProxy(true)).toContain('proxy_pass http://127.0.0.1:8000;');
  expect(webTemplate(plan)).toContain('RUN --network=none');
});

test('configures standalone services with custom roots and output', () => {
  const api = servicePlan('fastapi', new Set(['services/requirements.txt', 'services/server.py']),
    JSON.stringify({ apiRoot: 'services', module: 'server', healthPath: '/ready' }));
  expect(pythonTemplate(api)).toContain('server:app');
  expect(api.healthPath).toBe('/ready');
  const web = servicePlan('vite', files, JSON.stringify({ output: 'public/build' }));
  expect(webTemplate(web)).toContain('/source/frontend/public/build/');
  expect(webProxy(false)).not.toContain('proxy_pass');
  expect(() => servicePlan('vite', new Set(['package.json']))).toThrow('package-lock.json');
});

test('only a public API base may enter a Vite template', () => {
  const url = 'https://api.example.com/v1';
  expect(webTemplate(servicePlan('vite', files, '{}', url))).toContain(`ENV VITE_API_URL=${url}`);
  expect(webProxy(false, url)).toContain(url);
  expect(() => servicePlan('vite', files, '{}', 'https://example.com/\nRUN echo')).toThrow('backend URL');
  expect(() => servicePlan('fullstack', files, '{}', url)).toThrow('backend URL');
});

test.each([{ webRoot: '../outside' }, { output: '/tmp' }, { module: 'main:other' }, { command: 'custom' },
  { apiRoot: 'api\nRUN echo' }, { healthPath: 'https://example.com' }, { healthPath: '/' }])('rejects invalid manifest %j', config => {
  expect(() => servicePlan('fullstack', files, JSON.stringify(config))).toThrow('deploydeck.json');
});

test.each([[false, 'index.html'], [true, 'server.js']])('reports missing root files for node=%s', async (node, entry) => {
  const git = jest.fn().mockResolvedValue({ stdout: '' });
  await expect(readEntry(git, node)).rejects.toThrow(`Missing ${entry} at the repository root`);
  expect(git).toHaveBeenCalledTimes(1);
});

test('rejects a directory or symlink instead of packaging it as HTML', async () => {
  for (const mode of ['040000 tree', '120000 blob']) {
    await expect(readEntry(async () => ({ stdout: `${mode} hash\tindex.html` }), false)).rejects.toThrow('regular file');
  }
});

test('distinguishes oversized files from Git failures and returns readable content', async () => {
  const git = jest.fn().mockResolvedValueOnce({ stdout: '100644 blob hash\tindex.html' });
  const large = Object.assign(new Error(), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
  await expect(readEntry(git.mockRejectedValueOnce(large), false)).rejects.toThrow('exceeds the 2 MiB limit');
  git.mockResolvedValueOnce({ stdout: '100644 blob hash\tindex.html' }).mockRejectedValueOnce(new Error());
  await expect(readEntry(git, false)).rejects.toThrow('Git could not read');
  git.mockResolvedValueOnce({ stdout: '100755 blob hash\tserver.js' }).mockResolvedValueOnce({ stdout: 'ok' });
  await expect(readEntry(git, true)).resolves.toEqual({ entry: 'server.js', content: 'ok' });
});
