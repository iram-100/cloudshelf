// ════════════════════════════════════════════════════════════════
// HOLDS QUEUE (the Part C extra feature)
// When every copy of a book is out, members join a first-come queue.
// A freed copy does not go back on the shelf if someone is waiting:
// it is set aside for the first person in line for HOLD_PICKUP_DAYS.
// If they do not collect it in time, it passes to the next person.
//
// Hold states:  waiting -> ready -> fulfilled
//                  \         \--> expired   (not collected in time)
//                   \--> cancelled          (member, staff, or book withdrawn)
// `open: true` marks waiting/ready holds (used by the unique index).
//
// The catalogue (MySQL) and the holds (MongoDB) are two databases, so
// every step that touches both is written to be safe to repeat, and the
// sweep below repairs anything a crash or an outage left half done.
// ════════════════════════════════════════════════════════════════
const logger = require('./config/logger');
const { addDays } = require('./rules');

const RESTOCK_BATCH = 50;

function createHoldsService({ holds, restocks, clients, pickupDays }) {
  // The oldest waiting hold for a book becomes "ready". Atomic: two freed
  // copies at the same moment can never go to the same member.
  function promoteOldestWaiting(bookId, now) {
    return holds.findOneAndUpdate(
      { bookId, status: 'waiting' },
      {
        $set: { status: 'ready', readyAt: now, readyUntil: addDays(now, pickupDays) },
        $push: { statusHistory: { status: 'ready', at: now } }
      },
      { sort: { createdAt: 1 }, returnDocument: 'after' }
    );
  }

  // Put a copy back on the shelf. If the catalogue cannot be reached, the
  // copy is written down in `pending_restocks` and the sweep retries it,
  // so an outage can delay a copy but never lose it.
  async function putBackOnShelf(bookId, now) {
    try {
      await clients.returnCopy(bookId);
      return { restockPending: false };
    } catch (err) {
      await restocks.insertOne({ bookId, createdAt: now, attempts: 0, lastError: err.message });
      logger.warn('Catalogue unreachable - copy queued for restock', { bookId, error: err.message });
      return { restockPending: true };
    }
  }

  // Called whenever a copy comes free (return, cancelled ready hold, expired pickup)
  async function allocateFreedCopy(bookId, now = new Date()) {
    const hold = await promoteOldestWaiting(bookId, now);
    if (hold) {
      logger.info('Freed copy set aside for hold', { bookId, holdId: String(hold._id), memberId: hold.memberId });
      return { setAsideFor: hold.memberId, holdId: hold._id, restockPending: false };
    }
    return { setAsideFor: null, holdId: null, ...(await putBackOnShelf(bookId, now)) };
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

  // Retry copies that could not be put back while the catalogue was down
  async function retryPendingRestocks() {
    const pending = await restocks.find({}).sort({ createdAt: 1 }).limit(RESTOCK_BATCH).toArray();
    let restocked = 0;
    for (const item of pending) {
      try {
        await clients.returnCopy(item.bookId);
      } catch (err) {
        await restocks.updateOne({ _id: item._id }, { $inc: { attempts: 1 }, $set: { lastError: err.message } });
        break;   // the catalogue is still down: try again on the next sweep
      }
      await restocks.deleteOne({ _id: item._id });
      restocked += 1;
    }
    return restocked;
  }

  // Copies on the open shelf while people are waiting (a librarian added
  // copies, or a restock just went through) are moved to the queue.
  async function fillQueueFromShelf(now = new Date()) {
    const bookIds = await holds.distinct('bookId', { status: 'waiting' });
    let promoted = 0;
    for (const bookId of bookIds) {
      for (;;) {
        try {
          await clients.takeCopy(bookId);
        } catch (err) {
          if (err.status === 409) break;                        // nothing on the shelf
          if (err.status === 404) { await cancelHoldsForWithdrawnBook(bookId, now); break; }
          throw err;
        }
        const hold = await promoteOldestWaiting(bookId, now);
        if (!hold) {                                            // queue emptied meanwhile
          await putBackOnShelf(bookId, now);
          break;
        }
        promoted += 1;
        logger.info('Shelf copy moved to the holds queue', { bookId, holdId: String(hold._id) });
      }
    }
    return promoted;
  }

  // A withdrawn title can never be collected, so its open holds are closed
  async function cancelHoldsForWithdrawnBook(bookId, now) {
    await holds.updateMany(
      { bookId, open: true },
      {
        $set: { status: 'cancelled', open: false, closedAt: now },
        $push: { statusHistory: { status: 'cancelled', at: now, note: 'book withdrawn from the catalogue' } }
      }
    );
    logger.warn('Open holds cancelled - book withdrawn', { bookId });
  }

  // Runs every HOLD_SWEEP_SECONDS. Each step is independent, so one failing
  // (for example the catalogue being down) does not stop the others.
  async function sweep(now = new Date()) {
    const steps = { expired: expireStaleHolds, restocked: retryPendingRestocks, promoted: fillQueueFromShelf };
    const result = {};
    for (const [name, step] of Object.entries(steps)) {
      try {
        result[name] = await step(now);
      } catch (err) {
        result[name] = null;
        logger.error('Hold sweep step failed', { step: name, error: err.message });
      }
    }
    return result;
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

  return {
    allocateFreedCopy,
    expireStaleHolds,
    retryPendingRestocks,
    fillQueueFromShelf,
    sweep,
    claimReadyHold,
    unclaimHold,
    hasWaitingHolds,
    hasReadyHold
  };
}

module.exports = { createHoldsService };
