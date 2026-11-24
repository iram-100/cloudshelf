// Borrowing basket in Redis (was the CloudEats cart).
// Key:   basket:member{id}   e.g. basket:member4
// Value: { items: [{ bookId, title, isbn, author, addedAt }] }
// TTL:   1 hour, refreshed on every change (abandoned baskets clean themselves up)
const express = require('express');
const { wrap, requireCaller, requireSameMember } = require('../http');
const { checkBasketAdd, parsePositiveInt } = require('../rules');

const basketKey = (memberId) => `basket:member${memberId}`;

function createBasketStore(redisClient, ttlSeconds) {
  return {
    async read(memberId) {
      const raw = await redisClient.get(basketKey(memberId));
      return raw ? JSON.parse(raw) : { items: [] };
    },
    async write(memberId, basket) {
      if (basket.items.length === 0) return redisClient.del(basketKey(memberId));
      return redisClient.set(basketKey(memberId), JSON.stringify(basket), { EX: ttlSeconds });
    },
    ttl: (memberId) => redisClient.ttl(basketKey(memberId)),
    clear: (memberId) => redisClient.del(basketKey(memberId))
  };
}

function basketRouter({ basketStore, loans, clients, holdsService }) {
  const router = express.Router();
  router.use('/:memberId', requireCaller, requireSameMember);

  const present = async (memberId, basket) => ({
    items: basket.items,
    count: basket.items.length,
    expiresInSeconds: basket.items.length ? await basketStore.ttl(memberId) : null
  });

  // GET /api/basket/:memberId
  router.get('/:memberId', wrap(async (req, res) => {
    res.json(await present(req.memberId, await basketStore.read(req.memberId)));
  }));

  // POST /api/basket/:memberId/items   body: { bookId }
  router.post('/:memberId/items', wrap(async (req, res) => {
    const bookId = parsePositiveInt(req.body && req.body.bookId);
    if (!bookId) return res.status(400).json({ error: 'bookId must be a positive whole number' });

    const [book, member, basket, active] = await Promise.all([
      clients.getBook(bookId),
      clients.getMember(req.memberId),
      basketStore.read(req.memberId),
      loans.find({ memberId: req.memberId, status: 'active' }, { projection: { bookId: 1 } }).toArray()
    ]);
    const hasReadyHold = await holdsService.hasReadyHold(req.memberId, bookId);

    const check = checkBasketAdd({
      basketItems: basket.items,
      bookId,
      activeLoanBookIds: active.map((loan) => loan.bookId),
      maxActiveLoans: member.max_active_loans,
      book,
      hasReadyHold
    });
    if (!check.ok) {
      return res.status(check.status).json({ error: check.reason, canPlaceHold: Boolean(check.canPlaceHold) });
    }

    // Build a new basket instead of mutating the one we read
    const updated = {
      items: [...basket.items, {
        bookId, title: book.title, author: book.author, isbn: book.isbn, addedAt: new Date().toISOString()
      }]
    };
    await basketStore.write(req.memberId, updated);
    res.status(201).json(await present(req.memberId, updated));
  }));

  // DELETE /api/basket/:memberId/items/:bookId
  router.delete('/:memberId/items/:bookId', wrap(async (req, res) => {
    const bookId = parsePositiveInt(req.params.bookId);
    if (!bookId) return res.status(400).json({ error: 'bookId must be a positive whole number' });
    const basket = await basketStore.read(req.memberId);
    const updated = { items: basket.items.filter((item) => item.bookId !== bookId) };
    if (updated.items.length === basket.items.length) {
      return res.status(404).json({ error: 'That book is not in your basket' });
    }
    await basketStore.write(req.memberId, updated);
    res.json(await present(req.memberId, updated));
  }));

  // DELETE /api/basket/:memberId  (empty the basket)
  router.delete('/:memberId', wrap(async (req, res) => {
    await basketStore.clear(req.memberId);
    res.json({ items: [], count: 0, expiresInSeconds: null });
  }));

  return router;
}

module.exports = { basketRouter, createBasketStore, basketKey };
