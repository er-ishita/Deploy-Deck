const { randomUUID, randomBytes, createDecipheriv } = require('node:crypto');
const request = require('supertest');
const { createApp } = require('../dist/app');
const { Database } = require('../dist/database');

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
