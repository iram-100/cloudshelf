// Pure input checks for the member service. No database, no Express,
// so Jest can test every rule in milliseconds.

const ROLES = ['member', 'librarian', 'admin'];
const MIN_PASSWORD_LENGTH = 8;
const MAX_NAME_LENGTH = 255;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_PATTERN = /^\+?[0-9 -]{7,20}$/;

function normaliseEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : email;
}

// Returns { valid: true, value } or { valid: false, error }
function validateRegistration(body = {}) {
  const email = normaliseEmail(body.email);
  const { password, phone } = body;
  const fullName = typeof body.full_name === 'string' ? body.full_name.trim() : body.full_name;

  if (!email || !password || !fullName) {
    return { valid: false, error: 'Email, password, and full name are required' };
  }
  if (typeof email !== 'string' || !EMAIL_PATTERN.test(email)) {
    return { valid: false, error: 'Email address is not valid' };
  }
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return { valid: false, error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` };
  }
  if (typeof fullName !== 'string' || fullName.length > MAX_NAME_LENGTH) {
    return { valid: false, error: 'Full name is not valid' };
  }
  if (phone !== undefined && phone !== null && phone !== '' &&
      (typeof phone !== 'string' || !PHONE_PATTERN.test(phone))) {
    return { valid: false, error: 'Phone number is not valid' };
  }

  // Anything else in the body (for example "role": "admin") is ignored on purpose:
  // nobody can register themselves as staff.
  return {
    valid: true,
    value: { email, password, fullName, phone: phone || null }
  };
}

function validateRole(role) {
  if (!ROLES.includes(role)) {
    return { valid: false, error: 'role must be one of: ' + ROLES.join(', ') };
  }
  return { valid: true };
}

function parseId(raw) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

module.exports = {
  ROLES,
  MIN_PASSWORD_LENGTH,
  normaliseEmail,
  validateRegistration,
  validateRole,
  parseId
};
