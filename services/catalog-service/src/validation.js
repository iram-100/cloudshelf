// Pure rules for the catalogue: ISBN checks, new-book input, search input.
// A mistyped ISBN must be rejected before it reaches the database, and
// Jest can test every rule here without a database.

const MAX_COPIES = 100;
const MIN_YEAR = 1000;
const SHELF_PATTERN = /^[A-Z]{3}-\d{2}$/;           // e.g. TEC-04
const MAX_PAGE_SIZE = 50;
const DEFAULT_PAGE_SIZE = 20;

// Strip spaces and hyphens: "978-0-13-235088-4" -> "9780132350884"
function normaliseIsbn(raw) {
  return typeof raw === 'string' ? raw.replace(/[\s-]/g, '') : raw;
}

// ISBN-13 check digit: weights alternate 1,3,1,3... and the total must be a multiple of 10
function validateIsbn(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return { valid: false, error: 'ISBN is required' };
  }
  if (typeof raw !== 'string') {
    return { valid: false, error: 'ISBN must be a string' };
  }
  const isbn = normaliseIsbn(raw);
  if (!/^\d{13}$/.test(isbn)) {
    return { valid: false, error: 'ISBN must be 13 digits' };
  }
  if (!isbn.startsWith('978') && !isbn.startsWith('979')) {
    return { valid: false, error: 'ISBN-13 must start with 978 or 979' };
  }
  const sum = [...isbn.slice(0, 12)].reduce(
    (total, digit, i) => total + Number(digit) * (i % 2 === 0 ? 1 : 3),
    0
  );
  const checkDigit = (10 - (sum % 10)) % 10;
  if (checkDigit !== Number(isbn[12])) {
    return { valid: false, error: 'ISBN check digit is wrong (typo?)' };
  }
  return { valid: true, value: isbn };
}

function isWholeNumberInRange(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

function trimmed(value) {
  return typeof value === 'string' ? value.trim() : '';
}

// Body for POST /api/books
function validateNewBook(body = {}, currentYear = new Date().getFullYear()) {
  const isbn = validateIsbn(body.isbn);
  if (!isbn.valid) return isbn;

  const title = trimmed(body.title);
  const author = trimmed(body.author);
  const shelf = trimmed(body.shelf_location).toUpperCase();
  if (!title || !author) {
    return { valid: false, error: 'title and author are required' };
  }
  if (title.length > 255 || author.length > 255 || trimmed(body.publisher).length > 255) {
    return { valid: false, error: 'title, author and publisher must be 255 characters or fewer' };
  }
  if (!Number.isInteger(body.genre_id) || body.genre_id < 1) {
    return { valid: false, error: 'genre_id must be a positive whole number' };
  }
  if (!SHELF_PATTERN.test(shelf)) {
    return { valid: false, error: 'shelf_location must look like TEC-04' };
  }
  const copies = body.total_copies === undefined ? 1 : body.total_copies;
  if (!isWholeNumberInRange(copies, 1, MAX_COPIES)) {
    return { valid: false, error: `total_copies must be a whole number from 1 to ${MAX_COPIES}` };
  }
  const year = body.publish_year;
  if (year !== undefined && year !== null && !isWholeNumberInRange(year, MIN_YEAR, currentYear)) {
    return { valid: false, error: `publish_year must be between ${MIN_YEAR} and ${currentYear}` };
  }

  return {
    valid: true,
    value: {
      isbn: isbn.value,
      title,
      author,
      genreId: body.genre_id,
      publisher: trimmed(body.publisher) || null,
      publishYear: year || null,
      shelfLocation: shelf,
      totalCopies: copies,
      description: trimmed(body.description) || null
    }
  };
}

// Body for PATCH /api/books/:id (only these fields may change)
function validateBookUpdate(body = {}) {
  const changes = {};
  if (body.total_copies !== undefined) {
    if (!isWholeNumberInRange(body.total_copies, 1, MAX_COPIES)) {
      return { valid: false, error: `total_copies must be a whole number from 1 to ${MAX_COPIES}` };
    }
    changes.totalCopies = body.total_copies;
  }
  if (body.shelf_location !== undefined) {
    const shelf = trimmed(body.shelf_location).toUpperCase();
    if (!SHELF_PATTERN.test(shelf)) {
      return { valid: false, error: 'shelf_location must look like TEC-04' };
    }
    changes.shelfLocation = shelf;
  }
  if (body.description !== undefined) {
    changes.description = trimmed(body.description) || null;
  }
  if (Object.keys(changes).length === 0) {
    return { valid: false, error: 'Nothing to update (total_copies, shelf_location or description)' };
  }
  return { valid: true, value: changes };
}

// Escape % and _ so a search for "100%" does not match everything
function escapeLike(text) {
  return text.replace(/[\\%_]/g, (ch) => '\\' + ch);
}

function parseSearch(query = {}) {
  const q = trimmed(query.q);
  if (q && (q.length < 2 || q.length > 100)) {
    return { valid: false, error: 'Search text must be 2 to 100 characters' };
  }
  const limit = query.limit === undefined ? DEFAULT_PAGE_SIZE : Number(query.limit);
  const page = query.page === undefined ? 1 : Number(query.page);
  if (!isWholeNumberInRange(limit, 1, MAX_PAGE_SIZE) || !isWholeNumberInRange(page, 1, 10000)) {
    return { valid: false, error: `limit must be 1-${MAX_PAGE_SIZE} and page must be 1 or more` };
  }
  return {
    valid: true,
    value: {
      q,
      genre: trimmed(query.genre),
      availableOnly: query.available === 'true',
      limit,
      offset: (page - 1) * limit,
      page
    }
  };
}

function parseId(raw) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

module.exports = {
  MAX_COPIES,
  normaliseIsbn,
  validateIsbn,
  validateNewBook,
  validateBookUpdate,
  escapeLike,
  parseSearch,
  parseId
};
