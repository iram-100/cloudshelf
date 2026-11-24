-- ════════════════════════════════════════════════════════════════
-- CloudShelf Library: MySQL schema (runs once, on an empty volume)
--
-- CloudEats had:  menu_items, users, orders
-- CloudShelf has: genres, books, members
--   menu_items -> books    (a dish became a title with physical copies)
--   (category) -> genres   (free-text category became its own table)
--   users      -> members  (plus a role and a personal loan limit)
--   orders     -> moved out of MySQL: loans live in MongoDB
-- ════════════════════════════════════════════════════════════════

-- ── GENRES ──────────────────────────────────────────────────────
-- A lookup table instead of a free-text column, so "Science" and
-- "science " can never become two different genres.
CREATE TABLE IF NOT EXISTS genres (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(100) NOT NULL UNIQUE,
  description VARCHAR(255),
  created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ── BOOKS ───────────────────────────────────────────────────────
-- One row per title. The library may own several physical copies,
-- so availability is a count, not a yes/no flag.
CREATE TABLE IF NOT EXISTS books (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  isbn             CHAR(13)     NOT NULL UNIQUE,      -- ISBN-13, digits only
  title            VARCHAR(255) NOT NULL,
  author           VARCHAR(255) NOT NULL,
  genre_id         INT          NOT NULL,
  publisher        VARCHAR(255),
  publish_year     SMALLINT,
  shelf_location   VARCHAR(20)  NOT NULL,             -- e.g. "TEC-04"
  total_copies     INT UNSIGNED NOT NULL DEFAULT 1,
  available_copies INT UNSIGNED NOT NULL DEFAULT 1,
  description      TEXT,
  created_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  FOREIGN KEY (genre_id) REFERENCES genres(id),
  -- The database itself refuses impossible stock, even if code has a bug
  CONSTRAINT chk_copies CHECK (available_copies <= total_copies),
  INDEX idx_genre  (genre_id),
  INDEX idx_title  (title),
  INDEX idx_author (author)
);

-- ── MEMBERS ─────────────────────────────────────────────────────
-- Roles: member (default), librarian (manages the catalogue and
-- sees overdue loans), admin (manages roles).
CREATE TABLE IF NOT EXISTS members (
  id                INT AUTO_INCREMENT PRIMARY KEY,
  email             VARCHAR(255) NOT NULL UNIQUE,
  password_hash     VARCHAR(255) NOT NULL,            -- bcrypt, never plain text
  full_name         VARCHAR(255) NOT NULL,
  phone             VARCHAR(20),
  role              ENUM('member', 'librarian', 'admin') NOT NULL DEFAULT 'member',
  max_active_loans  TINYINT UNSIGNED NOT NULL DEFAULT 5,
  created_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_email (email)
);

-- ── SAMPLE DATA ─────────────────────────────────────────────────
INSERT IGNORE INTO genres (id, name, description) VALUES
  (1, 'Fiction',          'Novels and classic literature'),
  (2, 'Science',          'Physics, astronomy and the natural world'),
  (3, 'Technology',       'Software engineering, cloud and DevOps'),
  (4, 'History',          'World history and civilisations');

INSERT IGNORE INTO books
  (id, isbn, title, author, genre_id, publisher, publish_year, shelf_location, total_copies, available_copies, description)
VALUES
  (1,  '9780141439518', 'Pride and Prejudice',                    'Jane Austen',                 1, 'Penguin Classics', 2002, 'FIC-01', 3, 3, 'Elizabeth Bennet and Mr Darcy in Regency England.'),
  (2,  '9780141439471', 'Frankenstein',                           'Mary Shelley',                1, 'Penguin Classics', 2003, 'FIC-01', 2, 2, 'A scientist creates life and must face what he has made.'),
  (3,  '9780141439976', 'The Time Machine',                       'H. G. Wells',                 1, 'Penguin Classics', 2005, 'FIC-02', 2, 2, 'A Victorian inventor travels to the year 802,701.'),
  (4,  '9780451524935', '1984',                                   'George Orwell',               1, 'Signet Classics',  1961, 'FIC-02', 3, 3, 'Winston Smith and the surveillance state of Oceania.'),
  (5,  '9780061120084', 'To Kill a Mockingbird',                  'Harper Lee',                  1, 'Harper Perennial', 2006, 'FIC-03', 2, 2, 'Justice and childhood in a small Alabama town.'),
  (6,  '9780553380163', 'A Brief History of Time',                'Stephen Hawking',             2, 'Bantam',           1998, 'SCI-01', 2, 2, 'From the Big Bang to black holes, for the general reader.'),
  (7,  '9780345539434', 'Cosmos',                                 'Carl Sagan',                  2, 'Ballantine Books', 2013, 'SCI-01', 1, 1, 'A personal voyage through the universe.'),
  (8,  '9780132350884', 'Clean Code',                             'Robert C. Martin',            3, 'Prentice Hall',    2008, 'TEC-01', 3, 3, 'A handbook of agile software craftsmanship.'),
  (9,  '9780135957059', 'The Pragmatic Programmer',               'David Thomas, Andrew Hunt',   3, 'Addison-Wesley',   2019, 'TEC-01', 2, 2, '20th anniversary edition of the classic on the craft of programming.'),
  (10, '9781449373320', 'Designing Data-Intensive Applications',  'Martin Kleppmann',            3, 'O''Reilly Media',  2017, 'TEC-02', 2, 2, 'Reliable, scalable and maintainable data systems.'),
  (11, '9781491935675', 'Kubernetes: Up and Running',             'Kelsey Hightower et al.',     3, 'O''Reilly Media',  2017, 'TEC-03', 1, 1, 'Dive into the future of infrastructure.'),
  (12, '9781617294297', 'Cloud Native Patterns',                  'Cornelia Davis',              3, 'Manning',          2019, 'TEC-03', 1, 1, 'Designing change-tolerant software for the cloud.'),
  (13, '9781491929124', 'Site Reliability Engineering',           'Betsy Beyer et al.',          3, 'O''Reilly Media',  2016, 'TEC-04', 1, 1, 'How Google runs production systems.'),
  (14, '9781942788294', 'The Phoenix Project',                    'Gene Kim et al.',             3, 'IT Revolution',    2018, 'TEC-04', 2, 2, 'A novel about IT, DevOps and helping your business win.'),
  (15, '9780691166285', 'The Muqaddimah',                         'Ibn Khaldun',                 4, 'Princeton University Press', 2015, 'HIS-01', 2, 2, 'An introduction to history, written in 1377.'),
  (16, '9780393317558', 'Guns, Germs, and Steel',                 'Jared Diamond',               4, 'W. W. Norton',     1999, 'HIS-01', 2, 2, 'Why some societies came to dominate others.'),
  (17, '9780062316097', 'Sapiens',                                'Yuval Noah Harari',           4, 'Harper',           2015, 'HIS-02', 1, 1, 'A brief history of humankind.');
