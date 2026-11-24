// ════════════════════════════════════════════════════════════════
// CloudShelf MEMBER SERVICE (was CloudEats user-service)
//   Owns:  members table (MySQL)
//   Does:  register, login (issues JWT), member lookup, admin roles
//   Trust: only reachable through the API gateway, which verifies the
//          JWT and decides who may call each route.
// ════════════════════════════════════════════════════════════════
const express = require('express');
const bcrypt  = require('bcrypt');
const cors    = require('cors');
const jwt     = require('jsonwebtoken');
const logger  = require('./config/logger');
const morganMiddleware = require('./config/morganLogger');
const db      = require('./db');
const { ensureAdmin } = require('./bootstrap');
const { validateRegistration, validateRole, normaliseEmail, parseId } = require('./validation');

const SALT_ROUNDS = 10;                       // same value as Lab 3.2, never below 10
const SERVICE_NAME = 'member-service';
const PORT = Number(process.env.PORT) || 3001;

const app = express();
app.use(cors());
app.use(express.json({ limit: '10kb' }));
app.use(morganMiddleware);

// Never select password_hash for anything except login
const PUBLIC_COLUMNS = 'id, email, full_name, phone, role, max_active_loans, created_at';

const clientIp = (req) => req.headers['x-forwarded-for'] || req.ip;

// ── Health check (Docker Compose healthcheck + marking rubric)
app.get('/health', async (req, res) => {
  try {
    await db.query('SELECT 1');
    res.json({ status: 'ok', service: SERVICE_NAME, port: PORT, database: 'up' });
  } catch (err) {
    res.status(503).json({ status: 'degraded', service: SERVICE_NAME, database: 'down' });
  }
});

// ── POST /api/auth/register
app.post('/api/auth/register', async (req, res) => {
  const check = validateRegistration(req.body);
  if (!check.valid) {
    return res.status(400).json({ error: check.error });
  }
  const { email, password, fullName, phone } = check.value;

  try {
    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
    // role is not in the INSERT: every new account starts as 'member'
    const [result] = await db.query(
      'INSERT INTO members (email, password_hash, full_name, phone) VALUES (?, ?, ?, ?)',
      [email, passwordHash, fullName, phone]
    );
    logger.info('Member registered', { memberId: result.insertId, email });
    res.status(201).json({ message: 'Library account created', memberId: result.insertId });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      logger.warn('Registration failed - duplicate email', { email });
      return res.status(409).json({ error: 'Email already registered' });
    }
    logger.error('Registration error', { error: err.message });
    res.status(500).json({ error: 'Registration failed' });
  }
});

// ── POST /api/auth/login  (returns a signed JWT)
app.post('/api/auth/login', async (req, res) => {
  const email = normaliseEmail(req.body && req.body.email);
  const password = req.body && req.body.password;
  if (!email || !password || typeof password !== 'string') {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  try {
    const [rows] = await db.query(
      'SELECT id, email, password_hash, full_name, role FROM members WHERE email = ?',
      [email]
    );
    // Same message for "not found" and "wrong password" (no email enumeration)
    if (rows.length === 0) {
      logger.warn('Login failed - unknown email', { email, ip: clientIp(req) });
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const member = rows[0];
    const match  = await bcrypt.compare(password, member.password_hash);
    if (!match) {
      logger.warn('Login failed - wrong password', { email, ip: clientIp(req) });
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    logger.info('Member login successful', { memberId: member.id, email });
    // Payload = who this member is. Never put password data in a token.
    const token = jwt.sign(
      { memberId: member.id, email: member.email, name: member.full_name, role: member.role },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '24h', algorithm: 'HS256' }
    );

    res.json({
      message:  'Login successful',
      token,
      role:     member.role,
      memberId: member.id,
      fullName: member.full_name,
      email:    member.email
    });
  } catch (err) {
    logger.error('Login error', { error: err.message });
    res.status(500).json({ error: 'Login failed' });
  }
});

// ── GET /api/members/:memberId  (the loan service also calls this)
app.get('/api/members/:memberId', async (req, res) => {
  const memberId = parseId(req.params.memberId);
  if (!memberId) return res.status(400).json({ error: 'memberId must be a positive whole number' });

  try {
    const [rows] = await db.query(`SELECT ${PUBLIC_COLUMNS} FROM members WHERE id = ?`, [memberId]);
    if (rows.length === 0) return res.status(404).json({ error: 'Member not found' });
    res.json(rows[0]);
  } catch (err) {
    logger.error('Member lookup error', { error: err.message });
    res.status(500).json({ error: 'Could not load member' });
  }
});

// ── ADMIN ROUTES (the gateway only lets role=admin reach these) ──

// GET /api/admin/members — every member with their role
app.get('/api/admin/members', async (req, res) => {
  try {
    const [rows] = await db.query(`SELECT ${PUBLIC_COLUMNS} FROM members ORDER BY id`);
    res.json({ members: rows });
  } catch (err) {
    logger.error('Admin list error', { error: err.message });
    res.status(500).json({ error: 'Could not list members' });
  }
});

// GET /api/admin/stats — how many members per role
app.get('/api/admin/stats', async (req, res) => {
  try {
    const [rows] = await db.query('SELECT role, COUNT(*) AS n FROM members GROUP BY role');
    const byRole = Object.fromEntries(rows.map((r) => [r.role, r.n]));
    res.json({
      totalMembers: rows.reduce((sum, r) => sum + r.n, 0),
      byRole,
      requestedBy: req.headers['x-member-email']
    });
  } catch (err) {
    logger.error('Admin stats error', { error: err.message });
    res.status(500).json({ error: 'Could not load stats' });
  }
});

// PATCH /api/admin/members/:id/role — promote to librarian, demote, etc.
app.patch('/api/admin/members/:id/role', async (req, res) => {
  const memberId = parseId(req.params.id);
  const role = req.body && req.body.role;
  const check = validateRole(role);
  if (!memberId) return res.status(400).json({ error: 'id must be a positive whole number' });
  if (!check.valid) return res.status(400).json({ error: check.error });

  // An admin cannot demote themselves and lock everyone out
  if (String(memberId) === req.headers['x-member-id'] && role !== 'admin') {
    return res.status(400).json({ error: 'You cannot remove your own admin role' });
  }

  try {
    const [result] = await db.query('UPDATE members SET role = ? WHERE id = ?', [role, memberId]);
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Member not found' });
    logger.info('Member role changed', { memberId, role, by: req.headers['x-member-email'] });
    res.json({ message: 'Role updated. The member must log in again to get it.', memberId, role });
  } catch (err) {
    logger.error('Admin role error', { error: err.message });
    res.status(500).json({ error: 'Could not update role' });
  }
});

// ── Start (skipped when Jest imports this file)
function start() {
  if (!process.env.JWT_SECRET) {
    logger.error('JWT_SECRET is not set - exiting');
    process.exit(1);
  }
  app.listen(PORT, () => logger.info(`${SERVICE_NAME} started`, { port: PORT }));
  ensureAdmin(db, SALT_ROUNDS).catch((err) =>
    logger.error('Admin bootstrap failed', { error: err.message })
  );
}

if (require.main === module) start();

module.exports = { app };
