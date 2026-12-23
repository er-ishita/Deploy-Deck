const { randomUUID, randomBytes, createDecipheriv, createHmac } = require('node:crypto');
const request = require('supertest');
const { createApp } = require('../dist/app');
const { Database } = require('../dist/database');
const { approved, parseStats } = require('../dist/runner');
const { DeploymentController } = require('../dist/deployments');

test('normalizes Docker memory units and rejects missing measurements', () => {
  const id = randomUUID();
  expect(parseStats(`deploydeck-${id} 12.34% 512KiB / 256MiB`)).toEqual({ id, cpuPercent: 12.34, memoryMiB: 0.5 });
  expect(parseStats(`deploydeck-${id} 0.00% 0B / 256MiB`).memoryMiB).toBe(0);
  expect(parseStats(`deploydeck-${id} -- -- / --`)).toBeNull();
});

test('streams changed releases only and rechecks authorization before sending logs', async () => {
  jest.useFakeTimers();
  const session = { authorize: jest.fn().mockResolvedValue(true) };
  const scope = { authorize: jest.fn().mockResolvedValue(true) };
  const controller = new DeploymentController(null, null, session, scope);
  const first = { id: randomUUID(), runtimeLog: 'ready' };
  const second = { id: randomUUID(), runtimeLog: 'starting' };
  controller.history = jest.fn().mockResolvedValue([first, second]);
  const events = [];
  const denied = jest.fn();
  const subscription = controller.stream({}).subscribe({ next: event => events.push(event.data), error: denied });
  try {
    await jest.advanceTimersByTimeAsync(2000);
    expect(events).toEqual([{ ids: [first.id, second.id], changed: [first, second] }]);
    const updated = { ...second, runtimeLog: 'ready', memoryMiB: 12 };
    controller.history.mockResolvedValue([first, updated]);
    await jest.advanceTimersByTimeAsync(2000);
    expect(events[1].changed).toEqual([updated]);
    scope.authorize.mockRejectedValue(new Error('Access revoked'));
    await jest.advanceTimersByTimeAsync(2000);
    expect(denied).toHaveBeenCalledTimes(1);
    expect(controller.history).toHaveBeenCalledTimes(3);
    expect(session.authorize).toHaveBeenCalledTimes(4);
  } finally {
    subscription.unsubscribe();
    jest.useRealTimers();
  }
});

const accounts = [];
let app, db, owner, outsider, base, project, environment;
const encryptionKey = randomBytes(32);
process.env.VARIABLE_KEY = encryptionKey.toString('hex');

async function register() {
  const client = request.agent(app.getHttpServer());
  const email = `${randomUUID()}@example.com`;
  const { body: { userId } } = await client.post('/api/auth/register').set('Origin', process.env.WEB_ORIGIN)
    .send({ email, password: randomUUID() }).expect(201);
  const { body } = await client.get('/api/auth/me').expect(200);
  const workspace = body.memberships[0].organization.id;
  const account = { client, workspace, userId };
  accounts.push(account);
  return account;
}

function send(method, path, data, account = owner) {
  return account.client[method](path).set('Origin', process.env.WEB_ORIGIN).send(data);
}

beforeAll(async () => {
  process.env.GITHUB_ACCOUNT_REQUIRED = 'false';
  app = await createApp();
  await app.init();
  db = app.get(Database);
  owner = await register();
  outsider = await register();
  base = `/api/workspaces/${owner.workspace}/projects`;
  await send('post', base, { name: 'Example' }).expect(201);
  const { body: [record] } = await owner.client.get(base).expect(200);
  project = `${base}/${record.id}`;
  environment = `${project}/environments/${record.environments[0].id}`;
}, 30000);

afterAll(async () => {
  for (const account of accounts) {
    await db.organization.delete({ where: { id: account.workspace } });
    await db.user.delete({ where: { id: account.userId } });
  }
  await app.close();
});

test('validates names, prevents duplicates and scopes writes to the entire parent chain', async () => {
  await send('post', base, { name: '   ' }).expect(400);
  await send('post', base, { name: 'Example' }).expect(409);
  await send('patch', project, { name: 'Other' }, outsider).expect(404);
  await send('delete', project.replace(owner.workspace, outsider.workspace), undefined, outsider).expect(404);
  const { body } = await send('post', base, { name: 'Temporary' }).expect(201);
  await send('delete', environment.replace(project, `${base}/${body.id}`)).expect(404);
  await send('patch', `${base}/${body.id}`, { name: 'Renamed' }).expect(200);
  await send('delete', `${base}/${body.id}`).expect(204);
  const membership = { userId: outsider.userId, organizationId: owner.workspace };
  await db.membership.create({ data: { ...membership, role: 'VIEWER' } });
  await outsider.client.get(base).expect(200);
  await send('post', base, { name: 'Other' }, outsider).expect(403);
  await db.membership.update({ where: { userId_organizationId: membership }, data: { role: 'DEVELOPER' } });
  await send('delete', project, undefined, outsider).expect(403);
  await db.membership.delete({ where: { userId_organizationId: membership } });
});

test('checks GitHub before saving a branch and supports disconnect', async () => {
  const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async () => Response.json([{ name: 'feature/test' }]));
  try {
    const repo = { owner: 'octocat', name: 'Hello-World' };
    await send('post', `${project}/branches`, { ...repo, name: '..' }).expect(400);
    expect(fetchMock).not.toHaveBeenCalled();
    await send('post', `${project}/branches`, repo).expect(200, { branches: ['feature/test'], more: false });
    expect(fetchMock.mock.calls[0][0]).toMatch(/page=1$/);
    await send('put', `${project}/repository`, { ...repo, branch: 'unknown' }).expect(400);
    await send('put', `${project}/repository`, { ...repo, branch: 'feature/test' }).expect(200);
    expect((await owner.client.get(base)).body[0].repository.branch).toBe('feature/test');
    await send('delete', `${project}/repository`).expect(204);
  } finally { fetchMock.mockRestore(); }
});

test('encrypts and replaces values, returns keys only and removes variables and environments', async () => {
  const path = `${environment}/variables`;
  const key = 'API_TOKEN';
  const value = randomUUID();
  await send('put', path, { key: 'bad-key', value }).expect(400);
  await send('put', path, { key, value: 'original' }).expect(200, { key });
  await send('put', path, { key, value }).expect(200, { key });
  const { body: [record] } = await owner.client.get(base);
  expect(record.environments).toHaveLength(3);
  const { id, variables } = record.environments[0];
  expect(variables).toEqual([{ key }]);
  const stored = await db.environmentVariable.findFirstOrThrow({ where: { environmentId: id, key } });
  const bytes = Buffer.from(stored.ciphertext);
  expect(bytes.includes(value)).toBe(false);
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  decipher.setAAD(Buffer.from(`${id}:${key}`));
  expect(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString()).toBe(value);
  await send('delete', `${path}/${key}`).expect(204);
  const created = await send('post', `${project}/environments`, { name: 'preview' }).expect(201);
  await send('delete', `${project}/environments/${created.body.id}`).expect(204);
  const logs = await db.auditLog.findMany({ where: { organizationId: owner.workspace } });
  expect(logs.some(log => log.action.startsWith('variable.saved:'))).toBe(true);
  expect(JSON.stringify(logs)).not.toContain(value);
});

test('links one session via OAuth and enforces GitHub ownership independently of workspace access', async () => {
  jest.replaceProperty(process, 'env', { ...process.env, GITHUB_ACCOUNT_REQUIRED: 'true', GITHUB_CLIENT_ID: 'test', GITHUB_CLIENT_SECRET: 'fixture' });
  const mock = jest.spyOn(global, 'fetch');
  const repo = { owner: 'octocat', name: 'Hello-World' };
  const id = Date.now();
  const metadata = { private: false, owner: { id }, full_name: 'octocat/Hello-World' };
  try {
    await send('post', `${project}/branches`, repo).expect(403);
    const start = await send('post', '/api/github/start', {}).expect(201);
    const params = new URL(start.body.url).searchParams;
    expect(params.get('code_challenge_method')).toBe('S256');
    const callback = { state: params.get('state'), code: 'test-code' };
    await send('post', '/api/github/callback', callback, outsider).expect(400);
    mock.mockResolvedValueOnce(Response.json({ access_token: 'mock' })).mockResolvedValueOnce(Response.json({ id, login: 'octocat' }));
    await send('post', '/api/github/callback', callback).expect(204);
    await send('post', '/api/github/callback', callback).expect(400);
    mock.mockResolvedValueOnce(Response.json([metadata, { ...metadata, owner: { id: 1 } }]));
    await owner.client.get('/api/github/repositories').expect(200, { names: [metadata.full_name], more: false });
    await outsider.client.get('/api/github/repositories').expect(409);
    mock.mockResolvedValueOnce(Response.json({ ...metadata, owner: { id: 1 } }));
    await send('put', `${project}/repository`, { ...repo, branch: 'main' }).expect(403);
    mock.mockResolvedValueOnce(Response.json(metadata)).mockResolvedValueOnce(Response.json([{ name: 'main' }]));
    await send('post', `${project}/branches`, repo).expect(200);
    mock.mockResolvedValueOnce(Response.json(metadata)).mockResolvedValueOnce(Response.json([{ name: 'main' }]));
    await send('put', `${project}/repository`, { ...repo, branch: 'main' }).expect(200);
    mock.mockResolvedValueOnce(Response.json({ ...metadata, owner: { id: 1 } }));
    await send('post', `${environment}/deployments`, { runtime: 'vite' }).expect(403);
    await send('delete', `${project}/repository`).expect(204);
    await send('delete', '/api/github').expect(204);
    await send('post', `${project}/branches`, repo).expect(403);
  } finally { jest.restoreAllMocks(); }
});

test('pins a deployment, isolates its snapshot, blocks duplicates and cancels queued work', async () => {
  const path = `${environment}/deployments`;
  const repo = { owner: 'octocat', name: 'Hello-World', branch: 'feature/demo' };
  const sha = 'ab'.repeat(20);
  const fixture = { source: 'octocat/Hello-World', commitSha: sha, runtime: 'node' };
  process.env.APPROVED_SOURCES = `${fixture.source}@${sha}:static`;
  expect(approved(fixture)).toBe(false);
  expect(approved({ ...fixture, runtime: 'static' })).toBe(true);
  expect(approved({ ...fixture, runtime: 'static', commitSha: 'cd'.repeat(20) })).toBe(false);
  await send('post', path, { runtime: 'shell' }).expect(400);
  await send('post', path, { runtime: 'node' }).expect(409);
  await send('post', path, { runtime: 'node' }, outsider).expect(404);
  const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async url => Response.json(
    url.includes('/branches/') ? { name: repo.branch, commit: { sha } } : [{ name: repo.branch }],
  ));
  try {
    await send('put', `${project}/repository`, repo).expect(200);
    const key = 'DEMO_TOKEN';
    const value = randomUUID();
    await send('put', `${environment}/variables`, { key, value }).expect(200);
    const { body } = await send('post', path, { runtime: 'node' }).expect(202);
    expect(body).toMatchObject({ status: 'QUEUED', commitSha: sha });
    expect(fetchMock.mock.calls[1][0]).toContain('feature%2Fdemo');
    await send('post', path, { runtime: 'node' }).expect(409);
    await send('delete', environment).expect(409);
    await send('delete', project).expect(409);
    await send('delete', `${environment}/variables/${key}`).expect(204);
    const filter = { where: { deploymentId: body.id } };
    expect(await db.deploymentSecret.count(filter)).toBe(1);
    const history = await owner.client.get(path).expect(200);
    expect(history.body[0]).toMatchObject(fixture);
    expect(history.body[0]).not.toHaveProperty('secrets');
    expect(history.text).not.toContain(value);
    const overview = await owner.client.get(`${base}/overview`).expect(200);
    expect(overview.body.active[0].id).toBe(body.id);
    expect(overview.body.recent[0]).not.toHaveProperty('runtimeLog');
    expect(overview.text).not.toContain(value);
    await outsider.client.get(`${base}/overview`).expect(404);
    await outsider.client.get(`${path}/stream`).expect(404);
    await outsider.client.get(path).expect(404);
    await send('post', `${path}/${body.id}/stop`, {}, outsider).expect(404);
    await send('post', `${path}/${body.id}/stop`, {}).expect(202);
    expect(await db.deploymentSecret.count(filter)).toBe(0);
    expect((await owner.client.get(path)).body[0].status).toBe('STOPPED');
    await send('post', `${path}/${body.id}/rollback`, {}).expect(404);
  } finally { fetchMock.mockRestore(); }
});

test('detects the pinned layout within the workspace and keeps browser builds free of variables', async () => {
  const path = `${environment}/deployments`;
  const projectId = project.split('/').pop();
  const repo = { owner: 'example', name: 'app', branch: 'main' };
  await db.repository.upsert({ where: { projectId }, create: { projectId, ...repo }, update: repo });
  const sha = 'de'.repeat(20);
  const tree = ['frontend/index.html', 'frontend/package.json', 'requirements.txt'].map(path => ({ type: 'blob', path }));
  const mock = jest.spyOn(global, 'fetch').mockImplementation(async url => Response.json(
    url.includes('/git/trees/') ? { tree } : { name: 'main', commit: { sha } },
  ));
  try {
    await outsider.client.get(`${path}/detect`).expect(404);
    expect(mock).not.toHaveBeenCalled();
    const result = await owner.client.get(`${path}/detect`).expect(200);
    expect(result.body).toMatchObject({ runtime: 'fullstack', commitSha: sha, webRoot: 'frontend' });
    expect(mock.mock.calls[1][0]).toContain(`/git/trees/${sha}`);
    const hosting = `${environment}/hosting`;
    const config = { provider: 'firebase', destination: 'example-host', customDomain: 'App.Example.com', backendUrl: 'https://api.example.com/api/' };
    await send('put', hosting, config, outsider).expect(404);
    await send('put', hosting, { ...config, backendUrl: 'https://user:pass@example.com' }).expect(400);
    await send('put', hosting, { ...config, backendUrl: 'https://example.com/api?token=private' }).expect(400);
    await send('put', hosting, { ...config, customDomain: 'https://not-a-domain' }).expect(400);
    await send('put', hosting, config).expect(200);
    const projects = await owner.client.get(base).expect(200);
    expect(projects.body[0].environments.find(item => item.id === environment.split('/').pop())).toMatchObject({
      backendUrl: 'https://api.example.com/api', customDomain: 'app.example.com', provider: 'firebase',
    });
    await send('put', `${environment}/variables`, { key: 'API_ONLY', value: 'test' }).expect(200);
    for (const runtime of ['vite', 'fastapi']) {
      const { body } = await send('post', path, { runtime }).expect(202);
      const count = await db.deploymentSecret.count({ where: { deploymentId: body.id } });
      expect(count).toBe(runtime === 'vite' ? 0 : 1);
      const release = await db.deployment.findUniqueOrThrow({ where: { id: body.id } });
      expect(release.backendUrl).toBe(runtime === 'vite' ? 'https://api.example.com/api' : null);
      await send('post', `${path}/${body.id}/stop`, {}).expect(202);
    }
    await send('delete', `${environment}/variables/API_ONLY`).expect(204);
  } finally { mock.mockRestore(); }
});

test('verifies signed pushes, deduplicates retries and restores a healthy snapshot alongside a live release', async () => {
  const secret = randomUUID();
  process.env.GITHUB_WEBHOOK_SECRET = secret;
  const path = `${environment}/deployments`;
  const environmentId = environment.split('/').pop();
  const repo = { owner: 'octocat', name: randomUUID(), branch: 'main' };
  const projectId = project.split('/').pop();
  await db.repository.upsert({ where: { projectId }, create: { projectId, ...repo }, update: repo });
  const payload = { repository: { full_name: `${repo.owner}/${repo.name}` }, ref: 'refs/heads/main', after: 'cd'.repeat(20) };
  function deliver(body, key = secret) {
    const raw = JSON.stringify(body);
    const signature = createHmac('sha256', key).update(raw).digest('hex');
    return request(app.getHttpServer()).post('/api/hooks/github').type('json').set('X-GitHub-Event', 'push')
      .set('X-Hub-Signature-256', `sha256=${signature}`).send(raw);
  }
  await deliver(payload, randomUUID()).expect(403);
  await deliver(payload).expect(202, { queued: 0 });
  await send('put', `${path}/push`, { runtime: 'node' }, outsider).expect(404);
  await send('put', `${path}/push`, { runtime: 'fullstack' }).expect(200);
  await deliver({ ...payload, ref: 'refs/heads/other' }).expect(202, { queued: 0 });
  await send('put', `${environment}/variables`, { key: 'VERSION', value: 'one' }).expect(200);
  await deliver(payload).expect(202, { queued: 1 });
  await deliver(payload).expect(202, { queued: 0 });
  const prior = await db.deployment.findFirstOrThrow({ where: { environmentId, status: 'QUEUED' }, include: { secrets: true } });
  expect(prior.runtime).toBe('fullstack');
  await db.deployment.update({ where: { id: prior.id }, data: { readyAt: new Date(), status: 'STOPPED' } });
  await send('put', `${environment}/variables`, { key: 'VERSION', value: 'two' }).expect(200);
  await db.deployment.create({ data: { environmentId, status: 'RUNNING', commitSha: 'ef'.repeat(20) } });
  await send('post', `${path}/${prior.id}/rollback`, {}, outsider).expect(404);
  const { body } = await send('post', `${path}/${prior.id}/rollback`, {}).expect(202);
  expect(body.commitSha).toBe(payload.after);
  expect((await db.deployment.findUniqueOrThrow({ where: { id: body.id } })).runtime).toBe('fullstack');
  const restored = await db.deploymentSecret.findFirstOrThrow({ where: { deploymentId: body.id, key: 'VERSION' } });
  expect(restored.ciphertext).toEqual(prior.secrets[0].ciphertext);
  await send('delete', `${project}/repository`).expect(204);
  expect((await db.environment.findUniqueOrThrow({ where: { id: environmentId } })).pushRuntime).toBeNull();
});
