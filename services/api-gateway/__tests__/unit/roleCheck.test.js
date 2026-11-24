/**
 * A demoted librarian must lose staff access without waiting 24 h for the
 * token to expire, and staff requests must fail closed when the member
 * service cannot confirm the role.
 */
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createAuth } = require('../../src/auth');
const { createRoleCheck } = require('../../src/roleCheck');

const SECRET = 'role-check-test-secret';
const librarianToken = jwt.sign({ memberId: 2, email: 'oliver@example.com', role: 'librarian' }, SECRET);
const memberToken = jwt.sign({ memberId: 4, email: 'emily@example.com', role: 'member' }, SECRET);

const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });

function appWith(fetchImpl, clock) {
  const auth = createAuth(SECRET);
  const roleCheck = createRoleCheck({ memberServiceUrl: 'http://member-service:3001', fetchImpl, clock, cacheMs: 30000 });
  const app = express();
  app.use(auth.stripIdentityHeaders);
  app.get('/staff', auth.authenticateToken, roleCheck.refreshRole, auth.requireRole('librarian', 'admin'),
    (req, res) => res.json({ role: req.headers['x-member-role'] }));
  return { app, roleCheck };
}

test('a librarian whose role is still librarian gets in', async () => {
  const fetchImpl = jest.fn().mockResolvedValue(reply(200, { role: 'librarian' }));
  const { app } = appWith(fetchImpl);
  const res = await request(app).get('/staff').set('Authorization', `Bearer ${librarianToken}`);
  expect(res.status).toBe(200);
  expect(fetchImpl).toHaveBeenCalledWith('http://member-service:3001/api/members/2', expect.any(Object));
});

test('a demoted librarian is refused even with an unexpired librarian token', async () => {
  const fetchImpl = jest.fn().mockResolvedValue(reply(200, { role: 'member' }));
  const { app } = appWith(fetchImpl);
  const res = await request(app).get('/staff').set('Authorization', `Bearer ${librarianToken}`);
  expect(res.status).toBe(403);
});

test('the role is cached, then looked up again after the cache time', async () => {
  let now = 1_000_000;
  const fetchImpl = jest.fn()
    .mockResolvedValueOnce(reply(200, { role: 'librarian' }))
    .mockResolvedValueOnce(reply(200, { role: 'member' }));
  const { app } = appWith(fetchImpl, () => now);
  const call = () => request(app).get('/staff').set('Authorization', `Bearer ${librarianToken}`);

  expect((await call()).status).toBe(200);
  now += 10_000;                       // inside the 30 s cache
  expect((await call()).status).toBe(200);
  expect(fetchImpl).toHaveBeenCalledTimes(1);

  now += 30_000;                       // cache expired, demotion now visible
  expect((await call()).status).toBe(403);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

test('fails closed (503) when the member service is down', async () => {
  const fetchImpl = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
  const { app } = appWith(fetchImpl);
  const res = await request(app).get('/staff').set('Authorization', `Bearer ${librarianToken}`);
  expect(res.status).toBe(503);
});

test('fails closed when the member service answers 500', async () => {
  const fetchImpl = jest.fn().mockResolvedValue(reply(500, {}));
  const { app } = appWith(fetchImpl);
  expect((await request(app).get('/staff').set('Authorization', `Bearer ${librarianToken}`)).status).toBe(503);
});

test('a deleted staff account gets 401', async () => {
  const fetchImpl = jest.fn().mockResolvedValue(reply(404, { error: 'Member not found' }));
  const { app } = appWith(fetchImpl);
  expect((await request(app).get('/staff').set('Authorization', `Bearer ${librarianToken}`)).status).toBe(401);
});

test('ordinary members skip the lookup entirely', async () => {
  const fetchImpl = jest.fn();
  const { app } = appWith(fetchImpl);
  const res = await request(app).get('/staff').set('Authorization', `Bearer ${memberToken}`);
  expect(res.status).toBe(403);           // blocked by requireRole, as before
  expect(fetchImpl).not.toHaveBeenCalled();
});

test('clearCache forces a fresh lookup', async () => {
  const fetchImpl = jest.fn().mockResolvedValue(reply(200, { role: 'admin' }));
  const { roleCheck } = appWith(fetchImpl);
  await roleCheck.currentRole(2);
  roleCheck.clearCache();
  await roleCheck.currentRole(2);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});
