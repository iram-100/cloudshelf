// Holds queue routes (Part C extra feature). Logic lives in ../holds.js.
const express = require('express');
const logger = require('../config/logger');
const { wrap, requireCaller, parseObjectId } = require('../http');
const { isStaff, checkHoldRequest, queuePosition, parsePositiveInt } = require('../rules');

function holdsRouter({ holds, loans, clients, holdsService, settings }) {
  const router = express.Router();
  router.use(requireCaller);

  // Add queue positions to a list of holds (one query per book)
  async function withPositions(list) {
    const bookIds = [...new Set(list.filter((h) => h.status === 'waiting').map((h) => h.bookId))];
    const waitingByBook = {};
    for (const bookId of bookIds) {
      waitingByBook[bookId] = await holds.find({ bookId, status: 'waiting' }).project({ createdAt: 1 }).toArray();
    }
    return list.map((hold) => ({
      ...hold,
      queuePosition: queuePosition(hold, waitingByBook[hold.bookId] || [])
    }));
  }

  // POST /api/holds   body: { bookId }
  router.post('/', wrap(async (req, res) => {
    const { memberId } = req.caller;
    const bookId = parsePositiveInt(req.body && req.body.bookId);
    if (!bookId) return res.status(400).json({ error: 'bookId must be a positive whole number' });

    await holdsService.expireStaleHolds();
    const [book, openHolds, active] = await Promise.all([
      clients.getBook(bookId),
      holds.find({ memberId, open: true }).toArray(),
      loans.find({ memberId, status: 'active' }, { projection: { bookId: 1 } }).toArray()
    ]);

    const check = checkHoldRequest({
      book,
      openHolds,
      activeLoanBookIds: active.map((loan) => loan.bookId),
      maxHolds: settings.MAX_HOLDS,
      memberId
    });
    if (!check.ok) return res.status(check.status).json({ error: check.reason });

    const now = new Date();
    const hold = {
      memberId,
      bookId,
      title: book.title,
      author: book.author,
      status: 'waiting',
      open: true,
      createdAt: now,
      readyAt: null,
      readyUntil: null,
      statusHistory: [{ status: 'waiting', at: now }]
    };
    try {
      const result = await holds.insertOne(hold);
      hold._id = result.insertedId;
    } catch (err) {
      // The unique index caught a double click that slipped past the check above
      if (err.code === 11000) return res.status(409).json({ error: 'You already have a hold on this book' });
      throw err;
    }

    const [presented] = await withPositions([hold]);
    logger.info('Hold placed', { memberId, bookId, position: presented.queuePosition });
    res.status(201).json({
      message: `You are number ${presented.queuePosition} in the queue for "${book.title}"`,
      hold: presented
    });
  }));

  // GET /api/holds/member/:memberId  (the member themselves or staff)
  router.get('/member/:memberId', wrap(async (req, res) => {
    const memberId = parsePositiveInt(req.params.memberId);
    if (!memberId) return res.status(400).json({ error: 'memberId must be a positive whole number' });
    if (memberId !== req.caller.memberId && !isStaff(req.caller.role)) {
      return res.status(403).json({ error: 'You can only see your own holds' });
    }
    await holdsService.expireStaleHolds();
    const list = await holds.find({ memberId }).sort({ createdAt: -1 }).limit(100).toArray();
    res.json({ holds: await withPositions(list) });
  }));

  // GET /api/holds/book/:bookId  (staff: who is waiting for this title)
  router.get('/book/:bookId', wrap(async (req, res) => {
    if (!isStaff(req.caller.role)) return res.status(403).json({ error: 'Library staff only' });
    const bookId = parsePositiveInt(req.params.bookId);
    if (!bookId) return res.status(400).json({ error: 'bookId must be a positive whole number' });
    const list = await holds.find({ bookId, open: true }).sort({ createdAt: 1 }).toArray();
    res.json({ bookId, holds: await withPositions(list) });
  }));

  // DELETE /api/holds/:holdId  (cancel; the member who placed it, or staff)
  router.delete('/:holdId', wrap(async (req, res) => {
    const holdId = parseObjectId(req.params.holdId);
    if (!holdId) return res.status(400).json({ error: 'holdId is not a valid id' });
    const existing = await holds.findOne({ _id: holdId });
    if (!existing) return res.status(404).json({ error: 'Hold not found' });
    if (existing.memberId !== req.caller.memberId && !isStaff(req.caller.role)) {
      return res.status(403).json({ error: 'This is not your hold' });
    }

    const now = new Date();
    const cancelled = await holds.findOneAndUpdate(
      { _id: holdId, open: true },
      {
        $set: { status: 'cancelled', open: false, closedAt: now },
        $push: { statusHistory: { status: 'cancelled', at: now, by: req.caller.memberId } }
      },
      { returnDocument: 'before' }
    );
    if (!cancelled) return res.status(409).json({ error: 'This hold is already closed' });

    // A cancelled "ready" hold frees the copy that was set aside
    if (cancelled.status === 'ready') {
      await holdsService.allocateFreedCopy(cancelled.bookId, now);
    }
    logger.info('Hold cancelled', { holdId: String(holdId), by: req.caller.memberId });
    res.json({ message: 'Hold cancelled', holdId });
  }));

  return router;
}

module.exports = { holdsRouter };
