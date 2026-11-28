/**
 * Holds queue behaviour, tested against a small in-memory stand-in for the
 * MongoDB collection (it implements only the calls holds.js makes).
 */
const { createHoldsService } = require('../../src/holds');

function fakeHoldsCollection(initial) {
  let docs = initial.map((d) => ({ statusHistory: [], ...d }));
  const matches = (doc, filter) =>
    Object.entries(filter).every(([key, cond]) => {
      if (cond && typeof cond === 'object' && '$lt' in cond) return doc[key] < cond.$lt;
      return doc[key] === cond;
    });
  const apply = (doc, update) => {
    const next = { ...doc, ...(update.$set || {}) };
    Object.keys(update.$unset || {}).forEach((k) => delete next[k]);
    if (update.$push) next.statusHistory = [...doc.statusHistory, update.$push.statusHistory];
    return next;
  };
  return {
    all: () => docs,
    async findOneAndUpdate(filter, update, options = {}) {
      let candidates = docs.filter((d) => matches(d, filter));
      if (options.sort && options.sort.createdAt === 1) {
        candidates = [...candidates].sort((a, b) => a.createdAt - b.createdAt);
      }
      const found = candidates[0];
      if (!found) return null;
      const updated = apply(found, update);
      docs = docs.map((d) => (d === found ? updated : d));
      return options.returnDocument === 'before' ? found : updated;
    },
    async updateOne(filter, update) {
      const found = docs.find((d) => matches(d, filter));
      if (found) docs = docs.map((d) => (d === found ? apply(found, update) : d));
    },
    async updateMany(filter, update) {
      docs = docs.map((d) => (matches(d, filter) ? apply(d, update) : d));
    },
    async countDocuments(filter) {
      return docs.filter((d) => matches(d, filter)).length;
    },
    async distinct(field, filter) {
      return [...new Set(docs.filter((d) => matches(d, filter)).map((d) => d[field]))];
    }
  };
}

// Stand-in for the pending_restocks collection
function fakeRestocks() {
  let docs = [];
  let nextId = 1;
  return {
    all: () => docs,
    async insertOne(doc) { docs = [...docs, { _id: nextId++, ...doc }]; },
    find: () => ({ sort: () => ({ limit: () => ({ toArray: async () => [...docs] }) }) }),
    async deleteOne({ _id }) { docs = docs.filter((d) => d._id !== _id); },
    async updateOne({ _id }, update) {
      docs = docs.map((d) => (d._id === _id
        ? { ...d, ...update.$set, attempts: d.attempts + (update.$inc ? update.$inc.attempts : 0) }
        : d));
    }
  };
}

const NOW = new Date('2026-11-25T10:00:00Z');
const day = (n) => new Date(NOW.getTime() + n * 86400000);
const conflict = Object.assign(new Error('No copies available'), { status: 409 });
const gone = Object.assign(new Error('Book not found'), { status: 404 });
const down = Object.assign(new Error('catalog-service unreachable'), { status: 503 });

function setup(holdDocs) {
  const holds = fakeHoldsCollection(holdDocs);
  const restocks = fakeRestocks();
  const clients = {
    returnCopy: jest.fn().mockResolvedValue({}),
    takeCopy: jest.fn().mockRejectedValue(conflict)
  };
  const service = createHoldsService({ holds, restocks, clients, pickupDays: 3 });
  return { holds, restocks, clients, service };
}

describe('allocateFreedCopy', () => {
  test('with nobody waiting, the copy goes back on the shelf', async () => {
    const { service, clients } = setup([]);
    const result = await service.allocateFreedCopy(8, NOW);
    expect(result.setAsideFor).toBeNull();
    expect(clients.returnCopy).toHaveBeenCalledWith(8);
  });

  test('the OLDEST waiting hold gets the copy, for 3 days', async () => {
    const { service, clients, holds } = setup([
      { _id: 'b', memberId: 6, bookId: 8, status: 'waiting', open: true, createdAt: day(-1) },
      { _id: 'a', memberId: 5, bookId: 8, status: 'waiting', open: true, createdAt: day(-2) }
    ]);
    const result = await service.allocateFreedCopy(8, NOW);
    expect(result.setAsideFor).toBe(5);
    expect(clients.returnCopy).not.toHaveBeenCalled();
    const ready = holds.all().find((h) => h._id === 'a');
    expect(ready.status).toBe('ready');
    expect(ready.readyUntil).toEqual(day(3));
  });

  test('holds for other books are not touched', async () => {
    const { service, clients } = setup([
      { _id: 'x', memberId: 5, bookId: 9, status: 'waiting', open: true, createdAt: day(-2) }
    ]);
    await service.allocateFreedCopy(8, NOW);
    expect(clients.returnCopy).toHaveBeenCalledWith(8);
  });
});

describe('expireStaleHolds', () => {
  test('an uncollected copy passes to the next member in line', async () => {
    const { service, holds, clients } = setup([
      { _id: 'old', memberId: 5, bookId: 8, status: 'ready', open: true, createdAt: day(-9), readyUntil: day(-1) },
      { _id: 'next', memberId: 6, bookId: 8, status: 'waiting', open: true, createdAt: day(-5) }
    ]);
    const count = await service.expireStaleHolds(NOW);
    expect(count).toBe(1);
    const byId = Object.fromEntries(holds.all().map((h) => [h._id, h]));
    expect(byId.old).toMatchObject({ status: 'expired', open: false });
    expect(byId.next.status).toBe('ready');
    expect(clients.returnCopy).not.toHaveBeenCalled();
  });

  test('a ready hold still inside its pickup window is kept', async () => {
    const { service, holds } = setup([
      { _id: 'r', memberId: 5, bookId: 8, status: 'ready', open: true, createdAt: day(-2), readyUntil: day(1) }
    ]);
    expect(await service.expireStaleHolds(NOW)).toBe(0);
    expect(holds.all()[0].status).toBe('ready');
  });
});

describe('claimReadyHold / unclaimHold', () => {
  test('a member collects their ready copy at checkout, and a rollback restores it', async () => {
    const { service, holds } = setup([
      { _id: 'r', memberId: 5, bookId: 8, status: 'ready', open: true, createdAt: day(-2), readyUntil: day(1) }
    ]);
    const claimed = await service.claimReadyHold(5, 8, NOW);
    expect(claimed).toMatchObject({ status: 'fulfilled', open: false });

    await service.unclaimHold('r', NOW);
    expect(holds.all()[0]).toMatchObject({ status: 'ready', open: true });
  });

  test('another member cannot claim someone else\'s ready copy', async () => {
    const { service } = setup([
      { _id: 'r', memberId: 5, bookId: 8, status: 'ready', open: true, createdAt: day(-2), readyUntil: day(1) }
    ]);
    expect(await service.claimReadyHold(6, 8, NOW)).toBeNull();
  });
});

describe('catalogue outages never lose a copy', () => {
  test('a copy that cannot be put back is queued, then restocked by the sweep', async () => {
    const { service, restocks, clients } = setup([]);
    clients.returnCopy.mockRejectedValueOnce(down);

    const result = await service.allocateFreedCopy(8, NOW);
    expect(result.restockPending).toBe(true);
    expect(restocks.all()).toHaveLength(1);

    expect(await service.retryPendingRestocks()).toBe(1);
    expect(restocks.all()).toHaveLength(0);
    expect(clients.returnCopy).toHaveBeenCalledTimes(2);
  });

  test('while the catalogue is still down, the restock stays queued and counts the attempt', async () => {
    const { service, restocks, clients } = setup([]);
    clients.returnCopy.mockRejectedValue(down);
    await service.allocateFreedCopy(8, NOW);

    expect(await service.retryPendingRestocks()).toBe(0);
    expect(restocks.all()[0]).toMatchObject({ bookId: 8, attempts: 1 });
  });
});

describe('fillQueueFromShelf', () => {
  test('copies a librarian added go to the waiting members, oldest first', async () => {
    const { service, holds, clients } = setup([
      { _id: 'a', memberId: 5, bookId: 8, status: 'waiting', open: true, createdAt: day(-3) },
      { _id: 'b', memberId: 6, bookId: 8, status: 'waiting', open: true, createdAt: day(-2) },
      { _id: 'c', memberId: 7, bookId: 8, status: 'waiting', open: true, createdAt: day(-1) }
    ]);
    // two copies on the shelf, then none
    clients.takeCopy.mockResolvedValueOnce({}).mockResolvedValueOnce({}).mockRejectedValue(conflict);

    expect(await service.fillQueueFromShelf(NOW)).toBe(2);
    const status = Object.fromEntries(holds.all().map((h) => [h._id, h.status]));
    expect(status).toEqual({ a: 'ready', b: 'ready', c: 'waiting' });
  });

  test('with nothing on the shelf, nobody moves', async () => {
    const { service, holds } = setup([
      { _id: 'a', memberId: 5, bookId: 8, status: 'waiting', open: true, createdAt: day(-3) }
    ]);
    expect(await service.fillQueueFromShelf(NOW)).toBe(0);
    expect(holds.all()[0].status).toBe('waiting');
  });

  test('holds on a withdrawn book are cancelled', async () => {
    const { service, holds, clients } = setup([
      { _id: 'a', memberId: 5, bookId: 8, status: 'waiting', open: true, createdAt: day(-3) }
    ]);
    clients.takeCopy.mockRejectedValue(gone);
    await service.fillQueueFromShelf(NOW);
    expect(holds.all()[0]).toMatchObject({ status: 'cancelled', open: false });
  });
});

describe('sweep', () => {
  test('runs every step and keeps going when one fails', async () => {
    const { service, clients } = setup([
      { _id: 'a', memberId: 5, bookId: 8, status: 'waiting', open: true, createdAt: day(-3) }
    ]);
    clients.takeCopy.mockRejectedValue(down);          // fillQueueFromShelf will throw
    const result = await service.sweep(NOW);
    expect(result).toEqual({ expired: 0, restocked: 0, promoted: null });
  });
});

describe('queue checks', () => {
  test('hasWaitingHolds and hasReadyHold', async () => {
    const { service } = setup([
      { _id: 'w', memberId: 5, bookId: 8, status: 'waiting', open: true, createdAt: day(-1) },
      { _id: 'r', memberId: 6, bookId: 9, status: 'ready', open: true, createdAt: day(-1), readyUntil: day(2) }
    ]);
    expect(await service.hasWaitingHolds(8)).toBe(true);
    expect(await service.hasWaitingHolds(9)).toBe(false);
    expect(await service.hasReadyHold(6, 9)).toBe(true);
    expect(await service.hasReadyHold(5, 9)).toBe(false);
  });
});
