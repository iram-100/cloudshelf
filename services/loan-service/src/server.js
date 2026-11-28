// ════════════════════════════════════════════════════════════════
// CloudShelf LOAN SERVICE
//   Owns:  borrowing basket (Redis), loans + holds (MongoDB)
//   Calls: member-service (does this member exist, what is their limit)
//          catalog-service (take a copy off the shelf / put it back)
// ════════════════════════════════════════════════════════════════
const express = require('express');
const cors    = require('cors');
const logger  = require('./config/logger');
const morganMiddleware = require('./config/morganLogger');
const settings = require('./config/settings');
const { connectStores } = require('./stores');
const { createClients } = require('./clients');
const { createHoldsService } = require('./holds');
const { basketRouter, createBasketStore } = require('./routes/basket');
const { loansRouter } = require('./routes/loans');
const { holdsRouter } = require('./routes/holds');
const { errorHandler } = require('./http');

const SERVICE_NAME = 'loan-service';

function buildApp({ stores, clients }) {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '10kb' }));
  app.use(morganMiddleware);

  const holdsService = createHoldsService({
    holds: stores.holds,
    restocks: stores.restocks,
    clients,
    pickupDays: settings.HOLD_PICKUP_DAYS
  });
  const basketStore = createBasketStore(stores.redisClient, settings.BASKET_TTL_SECONDS);
  const deps = { ...stores, clients, holdsService, basketStore, settings };

  app.get('/health', async (req, res) => {
    try {
      await Promise.all([stores.mongoClient.db('admin').command({ ping: 1 }), stores.redisClient.ping()]);
      res.json({ status: 'ok', service: SERVICE_NAME, port: settings.PORT, mongo: 'up', redis: 'up' });
    } catch (err) {
      res.status(503).json({ status: 'degraded', service: SERVICE_NAME, error: err.message });
    }
  });

  app.use('/api/basket', basketRouter(deps));
  app.use('/api/loans', loansRouter(deps));
  app.use('/api/holds', holdsRouter(deps));
  app.use((req, res) => res.status(404).json({ error: 'Not found in loan-service' }));
  app.use(errorHandler);

  return { app, holdsService };
}

async function start() {
  const stores = await connectStores({
    mongoUrl: settings.MONGO_URL,
    mongoDb: settings.MONGO_DB,
    redisUrl: settings.REDIS_URL
  });
  const clients = createClients({
    memberUrl: settings.MEMBER_SERVICE_URL,
    catalogUrl: settings.CATALOG_SERVICE_URL,
    timeoutMs: settings.UPSTREAM_TIMEOUT_MS
  });
  const { app, holdsService } = buildApp({ stores, clients });

  app.listen(settings.PORT, () => logger.info(`${SERVICE_NAME} started`, { port: settings.PORT }));

  // Every HOLD_SWEEP_SECONDS: expire uncollected holds, retry copies the
  // catalogue missed, and move any shelf copies to members who are waiting.
  // Each step logs its own errors, so the sweep itself never throws.
  setInterval(() => { holdsService.sweep(); }, settings.HOLD_SWEEP_SECONDS * 1000).unref();
}

if (require.main === module) {
  start().catch((err) => {
    logger.error('loan-service failed to start', { error: err.message });
    process.exit(1);   // Docker's restart policy brings it back
  });
}

module.exports = { buildApp };
