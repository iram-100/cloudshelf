// Borrowing basket in Redis.
// Key:   basket:member{id}        e.g. basket:member4
// Type:  HASH, one field per book: field = bookId, value = JSON
//        { bookId, title, author, isbn, addedAt }
// TTL:   1 hour, refreshed on every change (abandoned baskets clean themselves up)
//
// Why a hash and not one JSON string?
// With a single string, two "add" requests at the same moment both read
// the old basket and the second write wipes out the first book.
// HSETNX / HDEL change one book at a time, atomically, inside Redis.
const express = require('express');
const { randomUUID } = require('crypto');
const { wrap, requireCaller, requireSameMember } = require('../http');
const { checkBasketAdd, parsePositiveInt } = require('../rules');

const basketKey = (memberId) => `basket:member${memberId}`;
const checkoutLockKey = (memberId) => `lock:checkout:member${memberId}`;
const CHECKOUT_LOCK_SECONDS = 60;
// Delete the lock only if it still holds OUR token (atomic inside Redis).
// Without this, a checkout slower than the lock's expiry could delete the
// lock a newer checkout is holding.
const RELEASE_IF_OWNER = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
  end
  return 0`;

function createBasketStore(redisClient, ttlSeconds) {
  return {
    // One checkout at a time per member (SET NX = only if nobody holds it).
    // Returns a token to release with, or null if a checkout is already running.
    // The lock expires by itself if the service crashes mid-checkout.
    async lockCheckout(memberId) {
      const token = randomUUID();
      const ok = await redisClient.set(checkoutLockKey(memberId), token, { NX: true, EX: CHECKOUT_LOCK_SECONDS });
      return ok === 'OK' ? token : null;
    },
    unlockCheckout: (memberId, token) =>
      redisClient.eval(RELEASE_IF_OWNER, { keys: [checkoutLockKey(memberId)], arguments: [token] }),

    async read(memberId) {
      const fields = await redisClient.hGetAll(basketKey(memberId));
      const items = Object.values(fields)
        .map((raw) => JSON.parse(raw))
        .sort((a, b) => a.addedAt.localeCompare(b.addedAt));
      return { items };
    },

    // false when the book is already in the basket
    async add(memberId, item) {
      const added = await redisClient.hSetNX(basketKey(memberId), String(item.bookId), JSON.stringify(item));
      if (added) await redisClient.expire(basketKey(memberId), ttlSeconds);
      return Boolean(added);
    },

    // number of books actually removed
    async remove(memberId, bookIds) {
      if (bookIds.length === 0) return 0;
      const removed = await redisClient.hDel(basketKey(memberId), bookIds.map(String));
      if (removed) await redisClient.expire(basketKey(memberId), ttlSeconds);
      return removed;
    },

    ttl: (memberId) => redisClient.ttl(basketKey(memberId)),
    clear: (memberId) => redisClient.del(basketKey(memberId))
  };
}

function basketRouter({ basketStore, loans, clients, holdsService }) {
  const router = express.Router();
  router.use('/:memberId', requireCaller, requireSameMember);

  const present = async (memberId) => {
    const basket = await basketStore.read(memberId);
    return {
      items: basket.items,
      count: basket.items.length,
      expiresInSeconds: basket.items.length ? await basketStore.ttl(memberId) : null
    };
  };

  // GET /api/basket/:memberId
  router.get('/:memberId', wrap(async (req, res) => {
    res.json(await present(req.memberId));
  }));

  // POST /api/basket/:memberId/items   body: { bookId }
  router.post('/:memberId/items', wrap(async (req, res) => {
    const bookId = parsePositiveInt(req.body && req.body.bookId);
    if (!bookId) return res.status(400).json({ error: 'bookId must be a positive whole number' });

    const [book, member, basket, active, hasReadyHold] = await Promise.all([
      clients.getBook(bookId),
      clients.getMember(req.memberId),
      basketStore.read(req.memberId),
      loans.find({ memberId: req.memberId, status: 'active' }, { projection: { bookId: 1 } }).toArray(),
      holdsService.hasReadyHold(req.memberId, bookId)
    ]);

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

    const item = {
      bookId, title: book.title, author: book.author, isbn: book.isbn, addedAt: new Date().toISOString()
    };
    // HSETNX is the final word: if a parallel request added it first, say so
    if (!(await basketStore.add(req.memberId, item))) {
      return res.status(409).json({ error: 'This book is already in your basket', canPlaceHold: false });
    }
    // The loan limit is checked again, under a lock, at checkout
    res.status(201).json(await present(req.memberId));
  }));

  // DELETE /api/basket/:memberId/items/:bookId
  router.delete('/:memberId/items/:bookId', wrap(async (req, res) => {
    const bookId = parsePositiveInt(req.params.bookId);
    if (!bookId) return res.status(400).json({ error: 'bookId must be a positive whole number' });
    if ((await basketStore.remove(req.memberId, [bookId])) === 0) {
      return res.status(404).json({ error: 'That book is not in your basket' });
    }
    res.json(await present(req.memberId));
  }));

  // DELETE /api/basket/:memberId  (empty the basket)
  router.delete('/:memberId', wrap(async (req, res) => {
    await basketStore.clear(req.memberId);
    res.json({ items: [], count: 0, expiresInSeconds: null });
  }));

  return router;
}

module.exports = { basketRouter, createBasketStore, basketKey };
