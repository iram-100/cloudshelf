// ════════════════════════════════════════════════════════════════
// CloudShelf API GATEWAY — the only container with a published port.
// Every request enters here: identity is checked once, then the
// request is forwarded to the service that owns the data.
// ════════════════════════════════════════════════════════════════
const path    = require('path');
const express = require('express');
const cors    = require('cors');
const rateLimit = require('express-rate-limit');
const { createProxyMiddleware } = require('http-proxy-middleware');
const logger  = require('./config/logger');
const morganMiddleware = require('./config/morganLogger');
const { createAuth } = require('./auth');
const { createRoleCheck } = require('./roleCheck');
const { register, metricsMiddleware } = require('./metrics');

const PORT = Number(process.env.PORT) || 8000;
const VERSION = '1.0.0';
const AUTH_RATE_WINDOW_MS = 15 * 60 * 1000;
const AUTH_RATE_LIMIT = Number(process.env.AUTH_RATE_LIMIT) || 60;

// ── Service URLs (Docker Compose DNS names)
const SERVICES = {
  member:  process.env.MEMBER_SERVICE_URL  || 'http://member-service:3001',
  catalog: process.env.CATALOG_SERVICE_URL || 'http://catalog-service:3002',
  loan:    process.env.LOAN_SERVICE_URL    || 'http://loan-service:3003'
};

function proxy(target) {
  return createProxyMiddleware({
    target,
    changeOrigin: true,
    xfwd: true,          // add X-Forwarded-For so services see the real client IP
    // app.use('/api/books', ...) strips the prefix from req.url, but the
    // services define full paths, so put the original URL back.
    pathRewrite: (p, req) => req.originalUrl,
    on: {
      error: (err, req, res) => {
        logger.error('Upstream unavailable', { target, path: req.originalUrl, error: err.message });
        if (!res.headersSent) {
          res.status(503).json({ error: 'Upstream service unavailable', service: target.replace('http://', '') });
        }
      }
    }
  });
}

function buildApp(secret, roleCheck = createRoleCheck({ memberServiceUrl: SERVICES.member })) {
  const auth = createAuth(secret);
  const { requireSelf, requireRole, requireSelfOrRole, readsPublic, STAFF } = auth;

  // Logged in = valid JWT, and if the token claims a staff role, that role is still current
  const authenticated = [auth.authenticateToken, roleCheck.refreshRole];
  const staffGate = express.Router();
  staffGate.use(authenticated, requireRole(...STAFF));

  const app = express();
  app.disable('x-powered-by');
  app.use(cors());
  app.use(auth.stripIdentityHeaders);   // before anything else
  app.use(metricsMiddleware);
  app.use(morganMiddleware);
  // Do NOT add express.json() here: it would consume the body and proxied
  // POST/PATCH requests would hang. The gateway only forwards bytes.

  // Brute-force protection on login and register (in memory, per client IP)
  const authLimiter = rateLimit({
    windowMs: AUTH_RATE_WINDOW_MS,
    limit: AUTH_RATE_LIMIT,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many login attempts. Try again in 15 minutes.' }
  });

  app.get('/health', (req, res) =>
    res.json({ status: 'ok', service: 'api-gateway', port: PORT, version: VERSION, routes: SERVICES })
  );

  // ── Web pages (member site + admin dashboard), plain static files
  app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html' }));
  app.get('/dashboard', (req, res) => res.sendFile(path.join(__dirname, 'public', 'dashboard.html')));

  // ══════════════════════════════════════════════════════════════
  //  ROUTE TABLE  (Express takes the first match: specific before general)
  // ══════════════════════════════════════════════════════════════

  // Public
  app.use('/api/auth',   authLimiter, proxy(SERVICES.member));               // register + login
  app.use('/api/genres', proxy(SERVICES.catalog));                           // anyone may browse
  app.use('/api/books',  readsPublic(staffGate), proxy(SERVICES.catalog));   // GET public, POST/PATCH staff

  // A member's own data (staff may look members up at the desk)
  app.use('/api/members/:memberId', authenticated, requireSelfOrRole(...STAFF), proxy(SERVICES.member));
  app.use('/api/basket/:memberId',  authenticated, requireSelf, proxy(SERVICES.loan));
  app.use('/api/loans/member/:memberId', authenticated, requireSelfOrRole(...STAFF), proxy(SERVICES.loan));
  app.use('/api/holds/member/:memberId', authenticated, requireSelfOrRole(...STAFF), proxy(SERVICES.loan));

  // Staff only
  app.use('/api/loans/overdue', staffGate, proxy(SERVICES.loan));
  app.use('/api/loans/stats',   staffGate, proxy(SERVICES.loan));
  app.use('/api/holds/book',    staffGate, proxy(SERVICES.loan));

  // Any logged-in member (the loan service reads who they are from x-member-id)
  app.use('/api/loans', authenticated, proxy(SERVICES.loan));
  app.use('/api/holds', authenticated, proxy(SERVICES.loan));

  // Metrics: admin only, and they must come BEFORE the /api/admin proxy line
  const adminOnly = [...authenticated, requireRole('admin')];
  app.get('/api/admin/metrics', adminOnly, async (req, res) => {
    res.set('Content-Type', register.contentType);
    res.send(await register.metrics());
  });
  app.get('/api/admin/metrics/json', adminOnly, async (req, res) => {
    res.json(await register.getMetricsAsJSON());
  });
  app.use('/api/admin', adminOnly, proxy(SERVICES.member));

  // ── 404 for unknown routes (this includes /internal/*, which is never forwarded)
  app.use((req, res) =>
    res.status(404).json({
      error: 'Route not found in gateway',
      requestedPath: req.path,
      availableRoutes: ['/api/auth', '/api/genres', '/api/books', '/api/members', '/api/basket',
        '/api/loans', '/api/holds', '/api/admin']
    })
  );

  return app;
}

if (require.main === module) {
  if (!process.env.JWT_SECRET) {
    logger.error('JWT_SECRET is not set - exiting');
    process.exit(1);
  }
  const app = buildApp(process.env.JWT_SECRET);
  app.listen(PORT, () => {
    logger.info('api-gateway started', { port: PORT, services: SERVICES });
  });
}

module.exports = { buildApp };
