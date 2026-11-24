// Lending policy, read from the environment (12-factor, Week 4).
// Changing a rule is a .env edit plus `docker compose up -d`, not a code change.

function intFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive whole number, got "${raw}"`);
  }
  return value;
}

module.exports = {
  PORT:                 intFromEnv('PORT', 3003),
  LOAN_DAYS:            intFromEnv('LOAN_DAYS', 14),
  MAX_RENEWALS:         intFromEnv('MAX_RENEWALS', 2),
  MAX_HOLDS:            intFromEnv('MAX_HOLDS', 3),
  HOLD_PICKUP_DAYS:     intFromEnv('HOLD_PICKUP_DAYS', 3),
  BASKET_TTL_SECONDS:   intFromEnv('BASKET_TTL_SECONDS', 3600),   // Lab 4.2: SET ... EX 3600
  HOLD_SWEEP_SECONDS:   intFromEnv('HOLD_SWEEP_SECONDS', 60),
  UPSTREAM_TIMEOUT_MS:  intFromEnv('UPSTREAM_TIMEOUT_MS', 3000),
  MONGO_URL:            process.env.MONGO_URL || 'mongodb://mongo:27017',
  MONGO_DB:             process.env.MONGO_DB || 'cloudshelf_db',
  REDIS_URL:            process.env.REDIS_URL || 'redis://redis:6379',
  MEMBER_SERVICE_URL:   process.env.MEMBER_SERVICE_URL || 'http://member-service:3001',
  CATALOG_SERVICE_URL:  process.env.CATALOG_SERVICE_URL || 'http://catalog-service:3002',
  intFromEnv
};
