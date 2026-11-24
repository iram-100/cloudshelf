const mysql = require('mysql2/promise');

// One pool per service, created once and reused for every query.
// All values come from docker-compose.yml, which reads them from .env.
const pool = mysql.createPool({
  host:     process.env.DB_HOST || 'db',
  user:     process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit:    10,
  queueLimit:         0
});

module.exports = pool;
