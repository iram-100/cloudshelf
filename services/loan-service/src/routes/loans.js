// Loans in MongoDB.
// One document per borrowed book, because each book is returned and
// renewed on its own. Books borrowed together share a checkoutId.
const express = require('express');
const { randomUUID } = require('crypto');
const logger = require('../config/logger');
const { wrap, requireCaller, parseObjectId } = require('../http');
const {
  addDays, isStaff, presentLoan, canActOnLoan, checkRenewal, renewedDueDate, parsePositiveInt
} = require('../rules');

function loansRouter({ loans, holds, basketStore, clients, holdsService, settings }) {
  const router = express.Router();
  router.use(requireCaller);

  const staffOnly = (req, res, next) =>
    isStaff(req.caller.role) ? next() : res.status(403).json({ error: 'Library staff only' });

  // Take each basket book off the shelf (or claim the copy set aside by a hold).
  // Returns the books we got and the ones that were gone.
  // If anything unexpected fails part-way (catalogue down, Mongo error),
  // the copies already taken are put back before the error is passed on.
  async function reserveCopies(memberId, items, now) {
    const reserved = [];
    const unavailable = [];
    try {
      for (const item of items) {
        const hold = await holdsService.claimReadyHold(memberId, item.bookId, now);
        if (hold) {
          reserved.push({ ...item, holdId: hold._id });
          continue;
        }
        try {
          await clients.takeCopy(item.bookId);
          reserved.push({ ...item, holdId: null });
        } catch (err) {
          if (err.status === 409) {
            unavailable.push({ bookId: item.bookId, title: item.title, reason: 'No copies left on the shelf' });
          } else if (err.status === 404) {
            unavailable.push({ bookId: item.bookId, title: item.title, reason: 'No longer in the catalogue' });
          } else {
            throw err;
          }
        }
      }
    } catch (err) {
      await releaseCopies(reserved, now);
      throw err;
    }
    return { reserved, unavailable };
  }

  // Compensation (saga pattern): if saving the loans fails, give back what we took
  async function releaseCopies(reserved, now) {
    for (const item of reserved) {
      try {
        if (item.holdId) await holdsService.unclaimHold(item.holdId, now);
        else await clients.returnCopy(item.bookId);
      } catch (err) {
        logger.error('Compensation failed - stock may need a manual fix', { bookId: item.bookId, error: err.message });
      }
    }
  }

  // POST /api/loans  — check out everything in the basket.
  // A per-member lock makes checkout single-flight: two clicks (or two tabs)
  // cannot both read the same basket and get past the loan limit together.
  router.post('/', wrap(async (req, res) => {
    const { memberId } = req.caller;
    const lockToken = await basketStore.lockCheckout(memberId);
    if (!lockToken) {
      return res.status(409).json({ error: 'A checkout is already in progress for your account' });
    }
    try {
      await checkout(req, res, memberId);
    } finally {
      await basketStore.unlockCheckout(memberId, lockToken);
    }
  }));

  async function checkout(req, res, memberId) {
    const now = new Date();

    // Ask the member service that this member still exists (Lab 5.1, Part 8)
    const member = await clients.getMember(memberId);
    await holdsService.expireStaleHolds(now);

    const basket = await basketStore.read(memberId);
    if (basket.items.length === 0) {
      return res.status(400).json({ error: 'Your basket is empty' });
    }
    const activeCount = await loans.countDocuments({ memberId, status: 'active' });
    if (activeCount + basket.items.length > member.max_active_loans) {
      return res.status(409).json({
        error: `Loan limit reached: you have ${activeCount} out and may have ${member.max_active_loans}`
      });
    }

    const { reserved, unavailable } = await reserveCopies(memberId, basket.items, now);
    if (reserved.length === 0) {
      return res.status(409).json({ error: 'None of the books in your basket are available', unavailable });
    }

    const checkoutId = randomUUID();
    const docs = reserved.map((item) => ({
      checkoutId,
      memberId,
      bookId: item.bookId,
      isbn: item.isbn,
      title: item.title,
      author: item.author,
      status: 'active',
      borrowedAt: now,
      dueAt: addDays(now, settings.LOAN_DAYS),
      returnedAt: null,
      renewals: 0,
      viaHold: Boolean(item.holdId),
      statusHistory: [{ status: 'borrowed', at: now }]
    }));

    try {
      await loans.insertMany(docs);
    } catch (err) {
      // insertMany may have saved some documents before failing: remove them all
      await loans.deleteMany({ checkoutId }).catch((e) =>
        logger.error('Could not remove partial checkout', { checkoutId, error: e.message })
      );
      await releaseCopies(reserved, now);
      if (err.code === 11000) {
        return res.status(409).json({ error: 'You already have one of these books on loan' });
      }
      throw err;
    }

    // Checkout: the basket (temporary, Redis) became loans (permanent, MongoDB).
    // Only the borrowed books leave the basket; books that were gone stay
    // there so the member can place a hold on them.
    await basketStore.remove(memberId, docs.map((doc) => doc.bookId));

    logger.info('Checkout complete', { memberId, checkoutId, books: docs.length, unavailable: unavailable.length });
    res.status(201).json({
      // No date in the text: the browser shows dueAt in the reader's own time zone
      message: `Borrowed ${docs.length} book(s) for ${settings.LOAN_DAYS} days`,
      checkoutId,
      loans: docs.map((doc) => presentLoan(doc, now)),
      unavailable
    });
  }

  // GET /api/loans/member/:memberId?status=active|returned
  // (the gateway allows the member themselves or library staff)
  router.get('/member/:memberId', wrap(async (req, res) => {
    const memberId = parsePositiveInt(req.params.memberId);
    if (!memberId) return res.status(400).json({ error: 'memberId must be a positive whole number' });
    if (memberId !== req.caller.memberId && !isStaff(req.caller.role)) {
      return res.status(403).json({ error: 'You can only see your own loans' });
    }
    const filter = { memberId };
    if (req.query.status === 'active' || req.query.status === 'returned') filter.status = req.query.status;
    const now = new Date();
    const rows = await loans.find(filter).sort({ borrowedAt: -1 }).limit(200).toArray();
    res.json({ loans: rows.map((loan) => presentLoan(loan, now)) });
  }));

  // GET /api/loans/overdue  (staff)
  router.get('/overdue', staffOnly, wrap(async (req, res) => {
    const now = new Date();
    const rows = await loans.find({ status: 'active', dueAt: { $lt: now } }).sort({ dueAt: 1 }).toArray();
    res.json({ count: rows.length, loans: rows.map((loan) => presentLoan(loan, now)) });
  }));

  // GET /api/loans/stats  (staff) — numbers for the librarian panel
  router.get('/stats', staffOnly, wrap(async (req, res) => {
    const now = new Date();
    const [active, overdue, returned, waitingHolds, readyHolds] = await Promise.all([
      loans.countDocuments({ status: 'active' }),
      loans.countDocuments({ status: 'active', dueAt: { $lt: now } }),
      loans.countDocuments({ status: 'returned' }),
      holds.countDocuments({ status: 'waiting' }),
      holds.countDocuments({ status: 'ready' })
    ]);
    res.json({ active, overdue, returned, holds: { waiting: waitingHolds, ready: readyHolds } });
  }));

  // Shared by return and renew: load the loan and check who is asking
  async function loadLoanFor(req, res) {
    const loanId = parseObjectId(req.params.loanId);
    if (!loanId) {
      res.status(400).json({ error: 'loanId is not a valid id' });
      return null;
    }
    const loan = await loans.findOne({ _id: loanId });
    if (!loan) {
      res.status(404).json({ error: 'Loan not found' });
      return null;
    }
    if (!canActOnLoan(loan, req.caller.memberId, req.caller.role)) {
      res.status(403).json({ error: 'This is not your loan' });
      return null;
    }
    return loan;
  }

  // POST /api/loans/:loanId/return
  router.post('/:loanId/return', wrap(async (req, res) => {
    const loan = await loadLoanFor(req, res);
    if (!loan) return;
    const now = new Date();

    // Atomic: only an active loan can be returned, so a double click returns once
    const returned = await loans.findOneAndUpdate(
      { _id: loan._id, status: 'active' },
      {
        $set: { status: 'returned', returnedAt: now },
        $push: { statusHistory: { status: 'returned', at: now, by: req.caller.memberId } }
      },
      { returnDocument: 'after' }
    );
    if (!returned) return res.status(409).json({ error: 'This book was already returned' });

    const wasLate = loan.dueAt < now;
    let allocation = { setAsideFor: null };
    try {
      allocation = await holdsService.allocateFreedCopy(loan.bookId, now);
    } catch (err) {
      // The return is recorded; only the shelf count is behind. Logged for staff.
      logger.error('Return recorded but copy not put back', { bookId: loan.bookId, error: err.message });
    }

    logger.info('Book returned', { loanId: String(loan._id), memberId: loan.memberId, late: wasLate });
    res.json({
      message: allocation.setAsideFor
        ? 'Returned. This copy is now set aside for the next member in the holds queue'
        : 'Returned. Thank you',
      returnedLate: wasLate,
      loan: presentLoan(returned, now)
    });
  }));

  // POST /api/loans/:loanId/renew
  router.post('/:loanId/renew', wrap(async (req, res) => {
    const loan = await loadLoanFor(req, res);
    if (!loan) return;
    const now = new Date();

    const check = checkRenewal(loan, {
      now,
      maxRenewals: settings.MAX_RENEWALS,
      hasWaitingHolds: await holdsService.hasWaitingHolds(loan.bookId)
    });
    if (!check.ok) return res.status(409).json({ error: check.reason });

    const newDue = renewedDueDate(loan, settings.LOAN_DAYS);
    // Matching on the current renewals count stops two renewals racing each other
    const renewed = await loans.findOneAndUpdate(
      { _id: loan._id, status: 'active', renewals: loan.renewals },
      {
        $set: { dueAt: newDue },
        $inc: { renewals: 1 },
        $push: { statusHistory: { status: 'renewed', at: now, newDueAt: newDue } }
      },
      { returnDocument: 'after' }
    );
    if (!renewed) return res.status(409).json({ error: 'The loan changed while renewing. Please try again' });

    res.json({
      message: `Renewed for another ${settings.LOAN_DAYS} days`,
      renewalsLeft: settings.MAX_RENEWALS - renewed.renewals,
      loan: presentLoan(renewed, now)
    });
  }));

  return router;
}

module.exports = { loansRouter };
