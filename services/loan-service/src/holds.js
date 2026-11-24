// ════════════════════════════════════════════════════════════════
// HOLDS QUEUE (the Part C extra feature)
// When every copy of a book is out, members join a first-come queue.
// A returned copy does not go back on the shelf if someone is waiting:
// it is set aside for the first person in line for HOLD_PICKUP_DAYS.
// If they do not collect it in time, it passes to the next person.
//
// Hold states:  waiting -> ready -> fulfilled
//                  \         \--> expired   (not collected in time)
//                   \--> cancelled          (member or staff cancelled)
// `open: true` marks waiting/ready holds (used by the unique index).
// ════════════════════════════════════════════════════════════════
const logger = require('./config/logger');
const { addDays } = require('./rules');

function createHoldsService({ holds, clients, pickupDays }) {
  // Called whenever a copy comes free (return, cancelled ready hold, expired pickup).
  // findOneAndUpdate is atomic: two returns at the same moment can never
  // hand the same waiting hold two copies.
  async function allocateFreedCopy(bookId, now = new Date()) {
    const hold = await holds.findOneAndUpdate(
      { bookId, status: 'waiting' },
      {
        $set: { status: 'ready', readyAt: now, readyUntil: addDays(now, pickupDays) },
        $push: { statusHistory: { status: 'ready', at: now } }
      },
      { sort: { createdAt: 1 }, returnDocument: 'after' }
    );
    if (hold) {
      logger.info('Returned copy set aside for hold', { bookId, holdId: String(hold._id), memberId: hold.memberId });
      return { setAsideFor: hold.memberId, holdId: hold._id };
    }
    await clients.returnCopy(bookId);
    return { setAsideFor: null, holdId: null };
  }

  // Ready holds whose pickup window has passed become "expired" and the copy moves on.
  async function expireStaleHolds(now = new Date()) {
    let expired = 0;
    for (;;) {
      const hold = await holds.findOneAndUpdate(
        { status: 'ready', readyUntil: { $lt: now } },
        {
          $set: { status: 'expired', open: false, closedAt: now },
          $push: { statusHistory: { status: 'expired', at: now } }
        },
        { returnDocument: 'after' }
      );
      if (!hold) break;
      expired += 1;
      logger.info('Hold expired - not collected', { holdId: String(hold._id), bookId: hold.bookId });
      await allocateFreedCopy(hold.bookId, now);
    }
    return expired;
  }

  // At checkout: if this member has a ready hold, the set-aside copy is theirs.
  async function claimReadyHold(memberId, bookId, now = new Date()) {
    return holds.findOneAndUpdate(
      { memberId, bookId, status: 'ready' },
      {
        $set: { status: 'fulfilled', open: false, closedAt: now },
        $push: { statusHistory: { status: 'fulfilled', at: now } }
      },
      { returnDocument: 'after' }
    );
  }

  // Undo a claim if the loan could not be saved (keeps the copy reserved for them)
  async function unclaimHold(holdId, now = new Date()) {
    await holds.updateOne(
      { _id: holdId, status: 'fulfilled' },
      {
        $set: { status: 'ready', open: true },
        $unset: { closedAt: '' },
        $push: { statusHistory: { status: 'ready', at: now, note: 'checkout rolled back' } }
      }
    );
  }

  const hasWaitingHolds = async (bookId) => (await holds.countDocuments({ bookId, status: 'waiting' }, { limit: 1 })) > 0;

  const hasReadyHold = async (memberId, bookId) =>
    (await holds.countDocuments({ memberId, bookId, status: 'ready' }, { limit: 1 })) > 0;

  return { allocateFreedCopy, expireStaleHolds, claimReadyHold, unclaimHold, hasWaitingHolds, hasReadyHold };
}

module.exports = { createHoldsService };
