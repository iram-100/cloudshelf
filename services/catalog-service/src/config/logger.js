const winston = require('winston');
const path    = require('path');

// Levels (most to least severe): error, warn, info, http, debug
// LOG_LEVEL=http shows error+warn+info+http. LOG_LEVEL=debug shows everything.
const level = process.env.LOG_LEVEL || 'http';
const SERVICE_NAME = 'catalog-service';
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const MAX_LOG_FILES = 3;

// stdout is what `docker compose logs` reads. Files are optional so the
// same image also works on a cloud platform that only collects stdout.
const transports = [new winston.transports.Console()];
if (process.env.LOG_TO_FILE !== 'false' && process.env.NODE_ENV !== 'test') {
  const logDir = path.join(__dirname, '..', '..', 'logs');
  transports.push(
    new winston.transports.File({ filename: path.join(logDir, 'error.log'), level: 'error' }),
    new winston.transports.File({
      filename: path.join(logDir, 'combined.log'),
      maxsize: MAX_LOG_BYTES,
      maxFiles: MAX_LOG_FILES
    })
  );
}

const logger = winston.createLogger({
  level,
  silent: process.env.NODE_ENV === 'test',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  defaultMeta: { service: SERVICE_NAME },
  transports
});

module.exports = logger;
