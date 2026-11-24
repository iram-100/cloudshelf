/**
 * Unit tests for catalogue rules. In CloudEats this file tested validateRating;
 * a library's equivalent is "is this ISBN real, and is this book record sane?"
 */
const {
  validateIsbn,
  validateNewBook,
  validateBookUpdate,
  escapeLike,
  parseSearch,
  parseId,
  normaliseIsbn,
  MAX_COPIES
} = require('../../src/validation');

const NEW_BOOK = {
  isbn: '978-0-13-235088-4',
  title: 'Clean Code',
  author: 'Robert C. Martin',
  genre_id: 3,
  shelf_location: 'tec-01',
  total_copies: 2,
  publish_year: 2008
};

describe('validateIsbn', () => {
  test('accepts a real ISBN-13 (Clean Code)', () => {
    expect(validateIsbn('9780132350884')).toEqual({ valid: true, value: '9780132350884' });
  });

  test('accepts the same ISBN written with hyphens and spaces', () => {
    expect(validateIsbn('978-0-13 235088-4').value).toBe('9780132350884');
  });

  test('rejects a one-digit typo through the check digit', () => {
    expect(validateIsbn('9780132350885')).toEqual({ valid: false, error: 'ISBN check digit is wrong (typo?)' });
  });

  test('rejects 12 digits', () => {
    expect(validateIsbn('978013235088').error).toBe('ISBN must be 13 digits');
  });

  test('rejects letters', () => {
    expect(validateIsbn('97801323508X4').error).toBe('ISBN must be 13 digits');
  });

  test('rejects a prefix that is not 978 or 979', () => {
    expect(validateIsbn('1234567890128').error).toBe('ISBN-13 must start with 978 or 979');
  });

  test.each([undefined, null, ''])('rejects a missing ISBN (%p)', (raw) => {
    expect(validateIsbn(raw).error).toBe('ISBN is required');
  });

  test('rejects an ISBN sent as a number', () => {
    expect(validateIsbn(9780132350884).error).toBe('ISBN must be a string');
  });

  test('normaliseIsbn leaves non-strings alone', () => {
    expect(normaliseIsbn(42)).toBe(42);
  });
});

describe('validateNewBook', () => {
  test('accepts a complete book and normalises it', () => {
    const result = validateNewBook(NEW_BOOK, 2026);
    expect(result.valid).toBe(true);
    expect(result.value).toMatchObject({
      isbn: '9780132350884',
      shelfLocation: 'TEC-01',
      totalCopies: 2,
      publisher: null,
      description: null
    });
  });

  test('defaults to one copy', () => {
    const { total_copies, ...rest } = NEW_BOOK;
    expect(validateNewBook(rest, 2026).value.totalCopies).toBe(1);
  });

  test('passes on an ISBN error first', () => {
    expect(validateNewBook({ ...NEW_BOOK, isbn: 'bad' }).valid).toBe(false);
  });

  test('requires title and author', () => {
    expect(validateNewBook({ ...NEW_BOOK, author: '  ' }).error).toBe('title and author are required');
  });

  test('rejects a 256-character title', () => {
    expect(validateNewBook({ ...NEW_BOOK, title: 'a'.repeat(256) }).valid).toBe(false);
  });

  test('rejects a genre id sent as text', () => {
    expect(validateNewBook({ ...NEW_BOOK, genre_id: '3' }).error).toBe('genre_id must be a positive whole number');
  });

  test('rejects a shelf code in the wrong shape', () => {
    expect(validateNewBook({ ...NEW_BOOK, shelf_location: 'shelf 4' }).error).toBe('shelf_location must look like TEC-04');
  });

  test.each([0, MAX_COPIES + 1, 2.5])('rejects total_copies = %p', (copies) => {
    expect(validateNewBook({ ...NEW_BOOK, total_copies: copies }).valid).toBe(false);
  });

  test('rejects a publish year in the future', () => {
    expect(validateNewBook({ ...NEW_BOOK, publish_year: 2030 }, 2026).valid).toBe(false);
  });

  test('accepts a book with no publish year', () => {
    expect(validateNewBook({ ...NEW_BOOK, publish_year: null }, 2026).value.publishYear).toBeNull();
  });
});

describe('validateBookUpdate', () => {
  test('accepts a copies change', () => {
    expect(validateBookUpdate({ total_copies: 4 })).toEqual({ valid: true, value: { totalCopies: 4 } });
  });

  test('upper-cases a new shelf code', () => {
    expect(validateBookUpdate({ shelf_location: 'his-02' }).value.shelfLocation).toBe('HIS-02');
  });

  test('allows clearing the description', () => {
    expect(validateBookUpdate({ description: '' }).value.description).toBeNull();
  });

  test('rejects an empty update', () => {
    expect(validateBookUpdate({}).valid).toBe(false);
  });

  test('rejects zero copies', () => {
    expect(validateBookUpdate({ total_copies: 0 }).valid).toBe(false);
  });

  test('rejects a bad shelf code', () => {
    expect(validateBookUpdate({ shelf_location: 'X' }).valid).toBe(false);
  });
});

describe('search helpers', () => {
  test('escapeLike makes % and _ literal', () => {
    expect(escapeLike('100%_off\\')).toBe('100\\%\\_off\\\\');
  });

  test('parseSearch defaults to page 1 of 20', () => {
    expect(parseSearch({}).value).toEqual({
      q: '', genre: '', availableOnly: false, limit: 20, offset: 0, page: 1
    });
  });

  test('parseSearch turns page 3 of 10 into offset 20', () => {
    expect(parseSearch({ page: '3', limit: '10' }).value.offset).toBe(20);
  });

  test('parseSearch reads available=true', () => {
    expect(parseSearch({ available: 'true' }).value.availableOnly).toBe(true);
  });

  test('parseSearch rejects a 1-character search', () => {
    expect(parseSearch({ q: 'a' }).valid).toBe(false);
  });

  test('parseSearch rejects limit above 50', () => {
    expect(parseSearch({ limit: '500' }).valid).toBe(false);
  });

  test('parseId accepts only positive whole numbers', () => {
    expect([parseId('4'), parseId('0'), parseId('x')]).toEqual([4, null, null]);
  });
});
