// MongoDB (loans + holds, permanent) and Redis (borrowing basket, temporary).
// Temporary data goes to Redis (the basket expires after an hour);
// permanent records go to MongoDB (a loan stays for the member's history).
const { MongoClient } = require('mongodb');
const redis  = require('redis');
const logger = require('./config/logger');

async function connectStores({ mongoUrl, mongoDb, redisUrl }) {
  const mongoClient = new MongoClient(mongoUrl);
  await mongoClient.connect();
  const db = mongoClient.db(mongoDb);
  logger.info('MongoDB connected', { database: mongoDb });

  const redisClient = redis.createClient({ url: redisUrl });
  redisClient.on('error', (err) => logger.error('Redis error', { error: err.message }));
  await redisClient.connect();
  logger.info('Redis connected');

  const loans = db.collection('loans');
  const holds = db.collection('holds');
  // Copies that could not be put back on the shelf while the catalogue was
  // down. The hold sweep retries them, so an outage never loses a copy.
  const restocks = db.collection('pending_restocks');

  // Indexes match the questions the service asks most often
  await Promise.all([
    loans.createIndex({ memberId: 1, borrowedAt: -1 }),          // a member's history
    loans.createIndex({ status: 1, dueAt: 1 }),                   // overdue report
    loans.createIndex({ checkoutId: 1 }),
    // A member can never hold two active loans of the same title, even if
    // two requests race: the database refuses the second insert.
    loans.createIndex(
      { memberId: 1, bookId: 1 },
      { unique: true, partialFilterExpression: { status: 'active' }, name: 'one_active_loan_per_book' }
    ),
    holds.createIndex({ bookId: 1, status: 1, createdAt: 1 }),    // next in the queue
    holds.createIndex({ status: 1, readyUntil: 1 }),              // expired pickups
    // One open hold per member per book, enforced by the database itself
    holds.createIndex(
      { memberId: 1, bookId: 1 },
      { unique: true, partialFilterExpression: { open: true }, name: 'one_open_hold_per_book' }
    )
  ]);

  return { mongoClient, redisClient, loans, holds, restocks };
}

module.exports = { connectStores };
