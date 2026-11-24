/**
 * Gateway security: run real requests through the real middleware with supertest.
 * The "services" here are tiny echo handlers, so no containers are needed.
 */
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createAuth } = require('../../src/auth');

const SECRET = 'test-secret-not-used-anywhere-else';
const sign = (payload, secret = SECRET) => jwt.sign(payload, secret, { expiresIn: '1h' });
const member = sign({ memberId: 4, email: 'emily@example.com', role: 'member' });
const librarian = sign({ memberId: 2, email: 'oliver@example.com', role: 'librarian' });
const admin = sign({ memberId: 1, email: 'admin@example.com', role: 'admin' });

function app() {
  const a = createAuth(SECRET);
  const server = express();
  server.use(a.stripIdentityHeaders);
  const echo = (req, res) => res.json({
    id: req.headers['x-member-id'] || null,
    role: req.headers['x-member-role'] || null
  });
  const staffGate = express.Router();
  staffGate.use(a.authenticateToken, a.requireRole(...a.STAFF));
  server.use('/api/books', a.readsPublic(staffGate), echo);
  server.use('/api/basket/:memberId', a.authenticateToken, a.requireSelf, echo);
  server.use('/api/loans/member/:memberId', a.authenticateToken, a.requireSelfOrRole(...a.STAFF), echo);
  server.use('/api/admin', a.authenticateToken, a.requireRole('admin'), echo);
  server.use('/api/public', echo);
  return server;
}

describe('authenticateToken', () => {
  test('no token -> 401', async () => {
    const res = await request(app()).get('/api/basket/4');
    expect(res.status).toBe(401);
  });

  test('a token signed with another secret -> 401', async () => {
    const forged = sign({ memberId: 4, role: 'admin' }, 'attacker-secret');
    const res = await request(app()).get('/api/basket/4').set('Authorization', `Bearer ${forged}`);
    expect(res.status).toBe(401);
  });

  test('a tampered token -> 401', async () => {
    const res = await request(app()).get('/api/basket/4').set('Authorization', `Bearer ${member}x`);
    expect(res.status).toBe(401);
  });

  test('an expired token -> 401', async () => {
    const expired = jwt.sign({ memberId: 4, role: 'member', exp: Math.floor(Date.now() / 1000) - 60 }, SECRET);
    const res = await request(app()).get('/api/basket/4').set('Authorization', `Bearer ${expired}`);
    expect(res.status).toBe(401);
  });

  test('a token with "none" algorithm is refused', async () => {
    const none = jwt.sign({ memberId: 4, role: 'admin' }, null, { algorithm: 'none' });
    const res = await request(app()).get('/api/admin/members').set('Authorization', `Bearer ${none}`);
    expect(res.status).toBe(401);
  });

  test('wrong scheme (Basic) -> 401', async () => {
    const res = await request(app()).get('/api/basket/4').set('Authorization', `Basic ${member}`);
    expect(res.status).toBe(401);
  });

  test('a valid token passes the identity on as headers', async () => {
    const res = await request(app()).get('/api/basket/4').set('Authorization', `Bearer ${member}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: '4', role: 'member' });
  });
});

describe('forged identity headers', () => {
  test('x-member-* sent by a client never reach a public service', async () => {
    const res = await request(app()).get('/api/public').set('x-member-id', '1').set('x-member-role', 'admin');
    expect(res.body).toEqual({ id: null, role: null });
  });

  test('a member cannot upgrade themselves with an x-member-role header', async () => {
    const res = await request(app())
      .get('/api/admin/members')
      .set('Authorization', `Bearer ${member}`)
      .set('x-member-role', 'admin');
    expect(res.status).toBe(403);
  });
});

describe('requireSelf and requireSelfOrRole', () => {
  test('a member cannot open another member\'s basket', async () => {
    const res = await request(app()).get('/api/basket/5').set('Authorization', `Bearer ${member}`);
    expect(res.status).toBe(403);
  });

  test('a member can read their own loans', async () => {
    const res = await request(app()).get('/api/loans/member/4').set('Authorization', `Bearer ${member}`);
    expect(res.status).toBe(200);
  });

  test('a member cannot read someone else\'s loans', async () => {
    const res = await request(app()).get('/api/loans/member/5').set('Authorization', `Bearer ${member}`);
    expect(res.status).toBe(403);
  });

  test('a librarian can read any member\'s loans at the desk', async () => {
    const res = await request(app()).get('/api/loans/member/5').set('Authorization', `Bearer ${librarian}`);
    expect(res.status).toBe(200);
  });
});

describe('requireRole', () => {
  test('a librarian is not an admin', async () => {
    const res = await request(app()).get('/api/admin/members').set('Authorization', `Bearer ${librarian}`);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Access denied. This route requires role: admin.');
  });

  test('an admin gets in', async () => {
    const res = await request(app()).get('/api/admin/members').set('Authorization', `Bearer ${admin}`);
    expect(res.status).toBe(200);
  });

  test('requireRole without authentication first -> 401', async () => {
    const a = createAuth(SECRET);
    const server = express();
    server.get('/x', a.requireRole('admin'), (req, res) => res.send('no'));
    expect((await request(server).get('/x')).status).toBe(401);
  });
});

describe('readsPublic + staff gate (catalogue)', () => {
  test('anyone can browse books', async () => {
    expect((await request(app()).get('/api/books')).status).toBe(200);
  });

  test('adding a book without a token -> 401', async () => {
    expect((await request(app()).post('/api/books')).status).toBe(401);
  });

  test('a member cannot add a book', async () => {
    const res = await request(app()).post('/api/books').set('Authorization', `Bearer ${member}`);
    expect(res.status).toBe(403);
  });

  test('a librarian can add a book', async () => {
    const res = await request(app()).post('/api/books').set('Authorization', `Bearer ${librarian}`);
    expect(res.status).toBe(200);
    expect(res.body.role).toBe('librarian');
  });
});

test('createAuth refuses to start without a secret', () => {
  expect(() => createAuth('')).toThrow('JWT_SECRET is required');
});
