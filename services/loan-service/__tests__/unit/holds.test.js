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
    async countDocuments(filter) {
      return docs.filter((d) => matches(d, filter)).length;
    }
  };
}

const NOW = new Date('2026-11-25T10:00:00Z');
const day = (n) => new Date(NOW.getTime() + n * 86400000);

function setup(holdDocs) {
  const holds = fakeHoldsCollection(holdDocs);
  const clients = { returnCopy: jest.fn().mockResolvedValue({}) };
  const service = createHoldsService({ holds, clients, pickupDays: 3 });
  return { holds, clients, service };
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
