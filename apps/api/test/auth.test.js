const { randomUUID } = require('node:crypto');
const request = require('supertest');
const { createApp } = require('../dist/app');
const { Database } = require('../dist/database');
const { snapshot } = require('../dist/telemetry');

const credentials = { email: `${randomUUID()}@example.com`, password: randomUUID() };
const other = { ...credentials, email: `${randomUUID()}@example.com` };
let app, db, server;

beforeAll(async () => {
  app = await createApp();
  await app.init();
  db = app.get(Database);
  server = app.getHttpServer();
});

afterAll(async () => {
  const users = { email: { in: [credentials.email, other.email] } };
  await db.organization.deleteMany({ where: { memberships: { some: { user: users } } } });
  await db.user.deleteMany({ where: users });
  await app.close();
});

function post(path, data = {}) {
  return request(server).post(`/api/auth/${path}`).set('Origin', process.env.WEB_ORIGIN).send(data);
}

test('checks database health, request origin, authentication and input shape', async () => {
  await request(server).get('/api/health').expect(200, { status: 'ok' });
  await request(server).get('/api/auth/me').expect(401);
  await request(server).post('/api/auth/register').send(credentials).expect(403);
  await post('register', { ...credentials, role: 'OWNER' }).expect(400);
  await post('register', { ...credentials, password: 'short' }).expect(400);
});

test('correlates request logs without recording credentials, query values or cookies', async () => {
  const capture = jest.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const response = await post(`login?debug=${credentials.password}`, { ...credentials, extra: true })
      .set('Cookie', `test=${other.password}`).expect(400);
    const requestId = response.headers['x-request-id'];
    expect(requestId).toBeTruthy();
    const output = JSON.stringify(capture.mock.calls);
    expect(output).toContain(requestId);
    expect(output).not.toContain(credentials.email);
    expect(output).not.toContain(credentials.password);
    expect(output).not.toContain(other.password);
  } finally { capture.mockRestore(); }
});

test('exports bounded aggregate metrics without tenant identifiers', async () => {
  const api = await snapshot('api', db);
  expect(api).toContain('deploydeck_deployments{status="RUNNING"}');
  expect(api).toContain('deploydeck_http_requests_total{class="4xx"}');
  expect(api).not.toContain(credentials.email);
  expect(await snapshot('worker', db)).toMatch(/^deploydeck_heartbeat_seconds\{service="worker"\} \d+\n$/);
});

test('provisions an owner, isolates workspaces, revokes and expires sessions', async () => {
  const registration = await post('register', credentials).expect(201);
  const cookie = registration.headers['set-cookie'][0];
  expect(cookie).toMatch(/HttpOnly; SameSite=Strict/);
  const session = cookie.split(';')[0];
  const profile = await request(server).get('/api/auth/me').set('Cookie', session).expect(200);
  expect(profile.body).not.toHaveProperty('passwordHash');
  const [membership] = profile.body.memberships;
  expect(membership.role).toBe('OWNER');
  const path = `/api/workspaces/${membership.organization.id}/projects`;
  await request(server).get(path).set('Cookie', session).expect(200, []);
  const stranger = await post('register', other).expect(201);
  await request(server).get(path).set('Cookie', stranger.headers['set-cookie'][0].split(';')[0]).expect(404);
  await post('register', { ...credentials, email: credentials.email.toUpperCase() }).expect(409);
  await post('logout').set('Cookie', session).expect(204);
  await request(server).get(path).set('Cookie', session).expect(401);
  await post('login', { ...credentials, password: randomUUID() }).expect(401);
  const login = await post('login', credentials).expect(200);
  await db.session.updateMany({ where: { userId: login.body.userId }, data: { expiresAt: new Date(0) } });
  await request(server).get(path).set('Cookie', login.headers['set-cookie'][0].split(';')[0]).expect(401);
}, 30000);

test('throttles repeated invalid authentication submissions before password processing', async () => {
  const results = [];
  for (let attempt = 0; attempt < 9; attempt++) results.push((await post('login', {})).status);
  expect(results.at(-1)).toBe(429);
  await request(server).get('/api/health').expect(200);
});
