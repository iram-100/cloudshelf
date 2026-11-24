// Gateway security middleware (Labs 8.1 and 8.2, adapted to library roles).
//   1. stripIdentityHeaders  – nobody outside can send x-member-* headers
//   2. authenticateToken     – who are you? (verify the JWT)
//   3. requireSelf           – is this YOUR data? (token id == :memberId)
//   4. requireRole           – are you ALLOWED? (librarian, admin)
//   5. requireSelfOrRole     – your own data, or staff looking it up
const jwt = require('jsonwebtoken');

const IDENTITY_HEADERS = ['x-member-id', 'x-member-email', 'x-member-role'];
const STAFF = ['librarian', 'admin'];

function createAuth(secret) {
  if (!secret) throw new Error('JWT_SECRET is required');

  function stripIdentityHeaders(req, res, next) {
    IDENTITY_HEADERS.forEach((name) => delete req.headers[name]);
    next();
  }

  function authenticateToken(req, res, next) {
    const header = req.headers.authorization || '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) {
      return res.status(401).json({ error: 'No token provided. Please log in.' });
    }
    jwt.verify(token, secret, { algorithms: ['HS256'] }, (err, decoded) => {
      if (err || !decoded || !decoded.memberId) {
        return res.status(401).json({ error: 'Invalid or expired token. Please log in again.' });
      }
      req.member = decoded;   // { memberId, email, name, role, iat, exp }
      // Tell the services who is calling. These were deleted first, so they
      // can only ever hold values from a verified token.
      req.headers['x-member-id']    = String(decoded.memberId);
      req.headers['x-member-email'] = String(decoded.email);
      req.headers['x-member-role']  = String(decoded.role || 'member');
      next();
    });
  }

  function requireSelf(req, res, next) {
    if (String(req.member.memberId) !== req.params.memberId) {
      return res.status(403).json({ error: 'Access denied. You can only access your own data.' });
    }
    next();
  }

  function requireRole(...allowed) {
    return (req, res, next) => {
      if (!req.member) return res.status(401).json({ error: 'Not authenticated.' });
      if (!allowed.includes(req.member.role)) {
        return res.status(403).json({
          error: 'Access denied. This route requires role: ' + allowed.join(' or ') + '.'
        });
      }
      next();
    };
  }

  function requireSelfOrRole(...allowed) {
    return (req, res, next) => {
      if (allowed.includes(req.member.role) || String(req.member.memberId) === req.params.memberId) {
        return next();
      }
      return res.status(403).json({ error: 'Access denied. You can only access your own data.' });
    };
  }

  // Reads are public, anything that changes the catalogue needs staff
  function staffForWrites(req, res, next) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    return authenticateToken(req, res, () => requireRole(...STAFF)(req, res, next));
  }

  return {
    stripIdentityHeaders,
    authenticateToken,
    requireSelf,
    requireRole,
    requireSelfOrRole,
    staffForWrites,
    STAFF
  };
}

module.exports = { createAuth, IDENTITY_HEADERS, STAFF };
