// Prometheus metrics for the gateway (Lab 9.2), with library business counters.
const client = require('prom-client');

const register = new client.Registry();
client.collectDefaultMetrics({ register });   // CPU, memory, event-loop lag

const httpRequests = new client.Counter({
  name: 'http_requests_total',
  help: 'Requests through the gateway',
  labelNames: ['method', 'route', 'status'],
  registers: [register]
});

const httpDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'Request duration through the gateway',
  labelNames: ['method', 'route'],
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [register]
});

const activeRequests = new client.Gauge({
  name: 'http_active_requests',
  help: 'Requests currently being handled',
  registers: [register]
});

const logins = new client.Counter({
  name: 'cloudshelf_logins_total',
  help: 'Login attempts by outcome',
  labelNames: ['outcome'],
  registers: [register]
});

const registrations = new client.Counter({
  name: 'cloudshelf_registrations_total',
  help: 'Registration attempts by outcome',
  labelNames: ['outcome'],
  registers: [register]
});

const loanEvents = new client.Counter({
  name: 'cloudshelf_loan_events_total',
  help: 'Successful checkouts, returns, renewals and holds',
  labelNames: ['event'],
  registers: [register]
});

// /api/members/42 and /api/members/43 must be ONE label, or memory grows forever.
// Unknown paths (scanners, typos) all share the label "other".
const KNOWN = [
  '/api/auth', '/api/members', '/api/genres', '/api/books', '/api/basket',
  '/api/loans', '/api/holds', '/api/admin', '/health', '/dashboard', '/'
];

function routeLabel(originalUrl) {
  const parts = originalUrl.split('?')[0].split('/').filter(Boolean);
  const two = '/' + parts.slice(0, 2).join('/');
  const one = '/' + (parts[0] || '');
  if (KNOWN.includes(two)) return two;
  if (KNOWN.includes(one)) return one;
  return 'other';
}

// Which library event (if any) does a finished request represent?
function loanEventFor(method, path, status) {
  if (method !== 'POST' && method !== 'DELETE') return null;
  if (method === 'POST' && path === '/api/loans' && status === 201) return 'checkout';
  if (method === 'POST' && /^\/api\/loans\/[a-f0-9]{24}\/return$/i.test(path) && status === 200) return 'return';
  if (method === 'POST' && /^\/api\/loans\/[a-f0-9]{24}\/renew$/i.test(path) && status === 200) return 'renewal';
  if (method === 'POST' && path === '/api/holds' && status === 201) return 'hold_placed';
  return null;
}

function metricsMiddleware(req, res, next) {
  const end = httpDuration.startTimer();
  activeRequests.inc();
  res.on('finish', () => {
    const route = routeLabel(req.originalUrl);
    const path = req.originalUrl.split('?')[0];
    activeRequests.dec();
    end({ method: req.method, route });
    httpRequests.inc({ method: req.method, route, status: res.statusCode });

    if (req.method === 'POST' && path === '/api/auth/login') {
      logins.inc({ outcome: res.statusCode === 200 ? 'success' : 'failure' });
    }
    if (req.method === 'POST' && path === '/api/auth/register') {
      registrations.inc({ outcome: res.statusCode === 201 ? 'success' : 'failure' });
    }
    const event = loanEventFor(req.method, path, res.statusCode);
    if (event) loanEvents.inc({ event });
  });
  next();
}

module.exports = { register, metricsMiddleware, routeLabel, loanEventFor };
