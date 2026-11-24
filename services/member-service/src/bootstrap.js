// Creates the first admin account from .env on a fresh database.
// Why: Lab 8.2 promoted an admin by hand in MySQL. Doing it from .env means
// a clean `docker compose up` gives a working admin with no manual SQL,
// and the password still lives only in .env (never in Git).
const bcrypt = require('bcrypt');
const logger = require('./config/logger');
const { validateRegistration } = require('./validation');

const RETRY_DELAY_MS = 3000;
const MAX_ATTEMPTS = 10;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function ensureAdmin(db, saltRounds) {
  const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD) {
    logger.warn('ADMIN_EMAIL / ADMIN_PASSWORD not set - no admin account created');
    return;
  }

  const check = validateRegistration({
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
    full_name: ADMIN_NAME || 'Library Admin'
  });
  if (!check.valid) {
    logger.error('Admin bootstrap skipped - invalid ADMIN_* values', { error: check.error });
    return;
  }

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const [admins] = await db.query("SELECT id FROM members WHERE role = 'admin' LIMIT 1");
      if (admins.length > 0) {
        logger.info('Admin account already exists');
        return;
      }
      const hash = await bcrypt.hash(check.value.password, saltRounds);
      await db.query(
        "INSERT INTO members (email, password_hash, full_name, role) VALUES (?, ?, ?, 'admin')",
        [check.value.email, hash, check.value.fullName]
      );
      logger.info('Admin account created', { email: check.value.email });
      return;
    } catch (err) {
      // Someone already registered this email as a normal member. Never promote
      // an account whose password we did not set: that would hand admin to them.
      if (err.code === 'ER_DUP_ENTRY') {
        logger.error('Admin bootstrap skipped - ADMIN_EMAIL is already a member account');
        return;
      }
      logger.warn('Admin bootstrap waiting for database', { attempt, error: err.message });
      await wait(RETRY_DELAY_MS);
    }
  }
  throw new Error('database not reachable after ' + MAX_ATTEMPTS + ' attempts');
}

module.exports = { ensureAdmin };
