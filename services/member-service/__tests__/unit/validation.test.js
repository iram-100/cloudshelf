/**
 * Unit tests for member-service input rules (AAA pattern, as in Lab 6.2).
 */
const {
  validateRegistration,
  validateRole,
  normaliseEmail,
  parseId,
  MIN_PASSWORD_LENGTH
} = require('../../src/validation');

const VALID = { email: 'emily.carter@example.com', password: 'Library123', full_name: 'Emily Carter' };

describe('validateRegistration', () => {
  test('accepts a complete registration', () => {
    const result = validateRegistration(VALID);
    expect(result.valid).toBe(true);
    expect(result.value).toEqual({
      email: 'emily.carter@example.com',
      password: 'Library123',
      fullName: 'Emily Carter',
      phone: null
    });
  });

  test('lower-cases and trims the email so logins are not case sensitive', () => {
    const result = validateRegistration({ ...VALID, email: '  Emily.Carter@Example.COM ' });
    expect(result.value.email).toBe('emily.carter@example.com');
  });

  test.each([
    ['email', { ...VALID, email: undefined }],
    ['password', { ...VALID, password: '' }],
    ['full name', { ...VALID, full_name: '   ' }]
  ])('rejects a missing %s', (_field, body) => {
    expect(validateRegistration(body)).toEqual({
      valid: false,
      error: 'Email, password, and full name are required'
    });
  });

  test('rejects an empty body', () => {
    expect(validateRegistration().valid).toBe(false);
  });

  test('rejects an email without a domain', () => {
    expect(validateRegistration({ ...VALID, email: 'emily@' }).error).toBe('Email address is not valid');
  });

  test('rejects a password one character too short', () => {
    const short = 'x'.repeat(MIN_PASSWORD_LENGTH - 1);
    expect(validateRegistration({ ...VALID, password: short }).valid).toBe(false);
  });

  test('accepts a password of exactly the minimum length', () => {
    const exact = 'x'.repeat(MIN_PASSWORD_LENGTH);
    expect(validateRegistration({ ...VALID, password: exact }).valid).toBe(true);
  });

  test('rejects a password sent as a number', () => {
    expect(validateRegistration({ ...VALID, password: 12345678 }).valid).toBe(false);
  });

  test('rejects a name longer than 255 characters', () => {
    expect(validateRegistration({ ...VALID, full_name: 'a'.repeat(256) }).error).toBe('Full name is not valid');
  });

  test('accepts a valid phone number', () => {
    expect(validateRegistration({ ...VALID, phone: '+60 12-345 6789' }).value.phone).toBe('+60 12-345 6789');
  });

  test('rejects a phone number with letters', () => {
    expect(validateRegistration({ ...VALID, phone: 'call me' }).error).toBe('Phone number is not valid');
  });

  test('ignores a role field so nobody can register as admin', () => {
    const result = validateRegistration({ ...VALID, role: 'admin' });
    expect(result.valid).toBe(true);
    expect(result.value).not.toHaveProperty('role');
  });
});

describe('validateRole', () => {
  test.each(['member', 'librarian', 'admin'])('accepts %s', (role) => {
    expect(validateRole(role).valid).toBe(true);
  });

  test('rejects an unknown role', () => {
    expect(validateRole('superuser')).toEqual({
      valid: false,
      error: 'role must be one of: member, librarian, admin'
    });
  });
});

describe('normaliseEmail and parseId', () => {
  test('normaliseEmail leaves non-strings alone', () => {
    expect(normaliseEmail(undefined)).toBeUndefined();
  });

  test.each([['7', 7], ['0', null], ['-3', null], ['2.5', null], ['abc', null]])(
    'parseId(%s) -> %s',
    (raw, expected) => {
      expect(parseId(raw)).toBe(expected);
    }
  );
});
