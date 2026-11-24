// ════════════════════════════════════════════════════════════════
// CloudShelf CATALOG SERVICE (was CloudEats menu-service)
//   Owns:  genres + books tables (MySQL)
//   Does:  browse/search books, librarian adds/edits books,
//          and keeps the count of copies on the shelf.
//   /internal/* routes are for the loan service only. The gateway has
//   no route to them and this container publishes no port.
// ════════════════════════════════════════════════════════════════
const express = require('express');
const cors    = require('cors');
const logger  = require('./config/logger');
const morganMiddleware = require('./config/morganLogger');
const db      = require('./db');
const Q       = require('./queries');
const {
  validateIsbn, validateNewBook, validateBookUpdate, parseSearch, parseId
} = require('./validation');

const SERVICE_NAME = 'catalog-service';
const PORT = Number(process.env.PORT) || 3002;

const app = express();
app.use(cors());
app.use(express.json({ limit: '20kb' }));
app.use(morganMiddleware);

const fail = (res, err, message) => {
  logger.error(message, { error: err.message });
  res.status(500).json({ success: false, error: message });
};

// ── Health
app.get('/health', async (req, res) => {
  try {
    await db.query('SELECT 1');
    res.json({ status: 'ok', service: SERVICE_NAME, port: PORT, database: 'up' });
  } catch (err) {
    res.status(503).json({ status: 'degraded', service: SERVICE_NAME, database: 'down' });
  }
});

// ── GET /api/genres  (with how many titles and copies each has)
app.get('/api/genres', async (req, res) => {
  try {
    const [rows] = await db.query(Q.genresWithCounts);
    res.json({ success: true, data: rows });
  } catch (err) {
    fail(res, err, 'Could not load genres');
  }
});

// ── GET /api/books?q=&genre=&available=true&limit=&page=
app.get('/api/books', async (req, res) => {
  const search = parseSearch(req.query);
  if (!search.valid) return res.status(400).json({ success: false, error: search.error });

  try {
    const { listSql, listParams, countSql, countParams } = Q.buildSearch(search.value);
    const [[rows], [[{ total }]]] = await Promise.all([
      db.query(listSql, listParams),
      db.query(countSql, countParams)
    ]);
    res.json({
      success: true,
      data: rows,
      meta: { total, page: search.value.page, limit: search.value.limit }
    });
  } catch (err) {
    fail(res, err, 'Could not load books');
  }
});

// ── GET /api/books/genre/:genre  (CloudEats had /api/menu/category/:category)
app.get('/api/books/genre/:genre', async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT ${Q.BOOK_COLUMNS} ${Q.FROM_BOOKS} WHERE g.name = ? ORDER BY b.title`,
      [req.params.genre]
    );
    res.json({ success: true, data: rows });
  } catch (err) {
    fail(res, err, 'Could not load genre');
  }
});

// ── GET /api/books/isbn/:isbn
app.get('/api/books/isbn/:isbn', async (req, res) => {
  const isbn = validateIsbn(req.params.isbn);
  if (!isbn.valid) return res.status(400).json({ success: false, error: isbn.error });
  try {
    const [rows] = await db.query(Q.bookByIsbn, [isbn.value]);
    if (rows.length === 0) return res.status(404).json({ success: false, error: 'Book not found' });
    res.json({ success: true, data: rows[0] });
  } catch (err) {
    fail(res, err, 'Could not load book');
  }
});

// ── GET /api/books/:id
app.get('/api/books/:id', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: 'Book id must be a positive whole number' });
  try {
    const [rows] = await db.query(Q.bookById, [id]);
    if (rows.length === 0) return res.status(404).json({ success: false, error: 'Book not found' });
    res.json({ success: true, data: rows[0] });
  } catch (err) {
    fail(res, err, 'Could not load book');
  }
});

// ── POST /api/books  (librarian or admin, enforced at the gateway)
app.post('/api/books', async (req, res) => {
  const check = validateNewBook(req.body);
  if (!check.valid) return res.status(400).json({ success: false, error: check.error });
  const b = check.value;

  try {
    const [result] = await db.query(Q.insertBook, [
      b.isbn, b.title, b.author, b.genreId, b.publisher, b.publishYear,
      b.shelfLocation, b.totalCopies, b.totalCopies, b.description
    ]);
    logger.info('Book added', { bookId: result.insertId, isbn: b.isbn, by: req.headers['x-member-email'] });
    const [rows] = await db.query(Q.bookById, [result.insertId]);
    res.status(201).json({ success: true, data: rows[0] });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ success: false, error: 'A book with this ISBN already exists' });
    }
    if (err.code === 'ER_NO_REFERENCED_ROW_2') {
      return res.status(400).json({ success: false, error: 'genre_id does not exist' });
    }
    fail(res, err, 'Could not add book');
  }
});

// ── PATCH /api/books/:id  (librarian or admin)
app.patch('/api/books/:id', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: 'Book id must be a positive whole number' });
  const check = validateBookUpdate(req.body);
  if (!check.valid) return res.status(400).json({ success: false, error: check.error });
  const { totalCopies, shelfLocation, description } = check.value;

  try {
    const [existing] = await db.query(Q.bookById, [id]);
    if (existing.length === 0) return res.status(404).json({ success: false, error: 'Book not found' });

    if (totalCopies !== undefined) {
      const [result] = await db.query(Q.setTotalCopies, [totalCopies, totalCopies, id, totalCopies]);
      if (result.affectedRows === 0) {
        const out = existing[0].total_copies - existing[0].available_copies;
        return res.status(409).json({
          success: false,
          error: `${out} copies are on loan or on hold, so total_copies cannot go below ${out}`
        });
      }
    }
    if (shelfLocation !== undefined) {
      await db.query('UPDATE books SET shelf_location = ? WHERE id = ?', [shelfLocation, id]);
    }
    if (description !== undefined) {
      await db.query('UPDATE books SET description = ? WHERE id = ?', [description, id]);
    }
    logger.info('Book updated', { bookId: id, changes: Object.keys(check.value), by: req.headers['x-member-email'] });
    const [rows] = await db.query(Q.bookById, [id]);
    res.json({ success: true, data: rows[0] });
  } catch (err) {
    fail(res, err, 'Could not update book');
  }
});

// ── DELETE /api/books/:id  (librarian or admin: withdraw a title)
// Only when every copy is on the shelf. A book that is on loan or set aside
// for a hold cannot disappear, or its loan would point at nothing.
app.delete('/api/books/:id', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: 'Book id must be a positive whole number' });
  try {
    const [result] = await db.query(Q.deleteIfAllOnShelf, [id]);
    if (result.affectedRows === 0) {
      const [rows] = await db.query(Q.bookById, [id]);
      if (rows.length === 0) return res.status(404).json({ success: false, error: 'Book not found' });
      return res.status(409).json({ success: false, error: 'Some copies are on loan or on hold. Withdraw it once they are back' });
    }
    logger.info('Book withdrawn', { bookId: id, by: req.headers['x-member-email'] });
    res.json({ success: true, message: 'Book withdrawn from the catalogue', bookId: id });
  } catch (err) {
    fail(res, err, 'Could not withdraw book');
  }
});

// ══ INTERNAL (loan service only) ═════════════════════════════════

// Take one copy off the shelf. 409 when none are left.
app.post('/internal/books/:id/take-copy', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Book id must be a positive whole number' });
  try {
    const [result] = await db.query(Q.takeCopy, [id]);
    const [rows] = await db.query(Q.bookById, [id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Book not found' });
    if (result.affectedRows === 0) {
      return res.status(409).json({ error: 'No copies available', bookId: id });
    }
    res.json({ bookId: id, title: rows[0].title, isbn: rows[0].isbn, availableCopies: rows[0].available_copies });
  } catch (err) {
    logger.error('Take copy error', { error: err.message, bookId: id });
    res.status(500).json({ error: 'Could not take copy' });
  }
});

// Put one copy back on the shelf (a return, or undoing a failed checkout)
app.post('/internal/books/:id/return-copy', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Book id must be a positive whole number' });
  try {
    const [result] = await db.query(Q.putCopyBack, [id]);
    const [rows] = await db.query(Q.bookById, [id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Book not found' });
    if (result.affectedRows === 0) {
      // Already at total_copies: log it, but do not fail the member's return
      logger.warn('Return copy ignored - shelf already full', { bookId: id });
    }
    res.json({ bookId: id, availableCopies: rows[0].available_copies });
  } catch (err) {
    logger.error('Return copy error', { error: err.message, bookId: id });
    res.status(500).json({ error: 'Could not return copy' });
  }
});

if (require.main === module) {
  app.listen(PORT, () => logger.info(`${SERVICE_NAME} started`, { port: PORT }));
}

module.exports = { app };
