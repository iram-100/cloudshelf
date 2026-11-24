/**
 * The search builder must keep user text out of the SQL string itself.
 */
const { buildSearch } = require('../../src/queries');

const BASE = { q: '', genre: '', availableOnly: false, limit: 20, offset: 0 };

describe('buildSearch', () => {
  test('no filters: no WHERE clause, only paging params', () => {
    const s = buildSearch(BASE);
    expect(s.listSql).not.toContain('WHERE');
    expect(s.listParams).toEqual([20, 0]);
    expect(s.countParams).toEqual([]);
  });

  test('text search matches title, author or ISBN through placeholders', () => {
    const s = buildSearch({ ...BASE, q: 'orwell' });
    expect(s.listSql).toContain('b.title LIKE ? OR b.author LIKE ? OR b.isbn LIKE ?');
    expect(s.listParams).toEqual(['%orwell%', '%orwell%', '%orwell%', 20, 0]);
  });

  test('a hostile search string never appears in the SQL', () => {
    const attack = "x'; DROP TABLE books; --";
    const s = buildSearch({ ...BASE, q: attack });
    expect(s.listSql).not.toContain('DROP');
    expect(s.listParams[0]).toBe(`%${attack}%`);
  });

  test('genre and availability filters combine with AND', () => {
    const s = buildSearch({ ...BASE, genre: 'Science', availableOnly: true });
    expect(s.countSql).toContain('WHERE g.name = ? AND b.available_copies > 0');
    expect(s.countParams).toEqual(['Science']);
  });
});
