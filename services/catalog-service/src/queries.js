// All SQL for the catalogue in one place. Every value is a ? placeholder,
// so user input never becomes part of the SQL text (no SQL injection).
const { escapeLike } = require('./validation');

const BOOK_COLUMNS = `
  b.id, b.isbn, b.title, b.author, g.name AS genre, b.genre_id, b.publisher,
  b.publish_year, b.shelf_location, b.total_copies, b.available_copies,
  b.description, b.created_at, b.updated_at`;

// Books JOIN genres (Lab 4.1 style) so every result carries its genre name
const FROM_BOOKS = 'FROM books b JOIN genres g ON g.id = b.genre_id';

function buildSearch({ q, genre, availableOnly, limit, offset }) {
  const where = [];
  const params = [];
  if (q) {
    const like = `%${escapeLike(q)}%`;
    where.push('(b.title LIKE ? OR b.author LIKE ? OR b.isbn LIKE ?)');
    params.push(like, like, like);
  }
  if (genre) {
    where.push('g.name = ?');
    params.push(genre);
  }
  if (availableOnly) {
    where.push('b.available_copies > 0');
  }
  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
  return {
    listSql: `SELECT ${BOOK_COLUMNS} ${FROM_BOOKS} ${whereSql} ORDER BY b.title LIMIT ? OFFSET ?`,
    listParams: [...params, limit, offset],
    countSql: `SELECT COUNT(*) AS total ${FROM_BOOKS} ${whereSql}`,
    countParams: params
  };
}

module.exports = {
  BOOK_COLUMNS,
  FROM_BOOKS,
  buildSearch,

  genresWithCounts: `
    SELECT g.id, g.name, g.description,
           COUNT(b.id) AS titles,
           COALESCE(SUM(b.available_copies), 0) AS available_copies
    FROM genres g LEFT JOIN books b ON b.genre_id = g.id
    GROUP BY g.id, g.name, g.description
    ORDER BY g.name`,

  bookById: `SELECT ${BOOK_COLUMNS} ${FROM_BOOKS} WHERE b.id = ?`,
  bookByIsbn: `SELECT ${BOOK_COLUMNS} ${FROM_BOOKS} WHERE b.isbn = ?`,

  insertBook: `
    INSERT INTO books
      (isbn, title, author, genre_id, publisher, publish_year, shelf_location,
       total_copies, available_copies, description)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,

  // Atomic: the WHERE makes "check stock" and "take a copy" one step, so two
  // members can never take the last copy at the same time.
  takeCopy: 'UPDATE books SET available_copies = available_copies - 1 WHERE id = ? AND available_copies > 0',
  putCopyBack: 'UPDATE books SET available_copies = available_copies + 1 WHERE id = ? AND available_copies < total_copies',

  // Withdraw a title only when no copy is out (on loan or set aside for a hold)
  deleteIfAllOnShelf: 'DELETE FROM books WHERE id = ? AND available_copies = total_copies',

  // Change the number of copies the library owns. Copies currently out
  // (total - available) must still fit, so the WHERE blocks shrinking below that.
  // available is updated first, while total_copies still holds the old value.
  setTotalCopies: `
    UPDATE books
    SET available_copies = available_copies + ? - total_copies,
        total_copies = ?
    WHERE id = ? AND total_copies - available_copies <= ?`
};
