// Small Express helpers shared by the loan-service routes.
const { ObjectId } = require('mongodb');
const logger = require('./config/logger');
const { UpstreamError } = require('./clients');
const { parsePositiveInt } = require('./rules');

// Lets async route handlers throw: errors go to errorHandler below
const wrap = (handler) => (req, res, next) => handler(req, res, next).catch(next);

// Identity comes from headers the gateway sets after verifying the JWT.
// The gateway deletes any x-member-* header the client sends, so these
// cannot be forged from outside.
function requireCaller(req, res, next) {
  const memberId = parsePositiveInt(req.headers['x-member-id']);
  if (!memberId) {
    return res.status(401).json({ error: 'Missing member identity: call this service through the gateway' });
  }
  req.caller = { memberId, role: req.headers['x-member-role'] || 'member' };
  next();
}

// Defence in depth: the gateway already checks this, the service checks again
function requireSameMember(req, res, next) {
  const memberId = parsePositiveInt(req.params.memberId);
  if (!memberId) return res.status(400).json({ error: 'memberId must be a positive whole number' });
  if (memberId !== req.caller.memberId) {
    return res.status(403).json({ error: 'You can only use your own basket' });
  }
  req.memberId = memberId;
  next();
}

function parseObjectId(raw) {
  return typeof raw === 'string' && /^[a-f0-9]{24}$/i.test(raw) ? new ObjectId(raw) : null;
}

function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  // Malformed JSON (400) or a body over the size limit (413) from express.json()
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
    return res.status(err.status).json({ error: 'Invalid request body' });
  }
  if (err instanceof UpstreamError) {
    logger.warn('Upstream call failed', { service: err.service, status: err.status, error: err.message });
    return res.status(err.status).json({ error: err.message });
  }
  logger.error('Unhandled loan-service error', { error: err.message, stack: err.stack, path: req.originalUrl });
  res.status(500).json({ error: 'Something went wrong in the loan service' });
}

module.exports = { wrap, requireCaller, requireSameMember, parseObjectId, errorHandler };
