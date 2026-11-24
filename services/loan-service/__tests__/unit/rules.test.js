/**
 * Lending rules: due dates, overdue, renewals, basket limits, holds queue.
 */
const {
  addDays, isStaff, isOverdue, daysOverdue, presentLoan, canActOnLoan,
  checkRenewal, renewedDueDate, checkBasketAdd, checkHoldRequest, queuePosition, parsePositiveInt
} = require('../../src/rules');

const NOW = new Date('2026-11-25T10:00:00Z');
const loan = (overrides = {}) => ({
  memberId: 4,
  bookId: 8,
  status: 'active',
  dueAt: new Date('2026-12-01T10:00:00Z'),
  renewals: 0,
  ...overrides
});
const book = (overrides = {}) => ({ id: 8, title: 'Clean Code', available_copies: 2, ...overrides });

describe('dates and overdue', () => {
  test('addDays adds whole days', () => {
    expect(addDays(NOW, 14).toISOString()).toBe('2026-12-09T10:00:00.000Z');
  });

  test('a loan due in the future is not overdue', () => {
    expect(isOverdue(loan(), NOW)).toBe(false);
    expect(daysOverdue(loan(), NOW)).toBe(0);
  });

  test('a loan past its due date is overdue by whole days (rounded up)', () => {
    const late = loan({ dueAt: new Date('2026-11-23T09:00:00Z') });
    expect(isOverdue(late, NOW)).toBe(true);
    expect(daysOverdue(late, NOW)).toBe(3);
  });

  test('a returned loan is never overdue', () => {
    expect(isOverdue(loan({ status: 'returned', dueAt: new Date('2020-01-01') }), NOW)).toBe(false);
  });

  test('presentLoan adds the computed fields without changing the input', () => {
    const original = loan();
    const shown = presentLoan(original, NOW);
    expect(shown).toMatchObject({ isOverdue: false, daysOverdue: 0 });
    expect(original).not.toHaveProperty('isOverdue');
  });
});

describe('who may act on a loan', () => {
  test('the borrower may', () => expect(canActOnLoan(loan(), 4, 'member')).toBe(true));
  test('another member may not', () => expect(canActOnLoan(loan(), 5, 'member')).toBe(false));
  test('a librarian may', () => expect(canActOnLoan(loan(), 1, 'librarian')).toBe(true));
  test('isStaff knows the staff roles', () => {
    expect([isStaff('admin'), isStaff('librarian'), isStaff('member')]).toEqual([true, true, false]);
  });
});

describe('checkRenewal', () => {
  const opts = { now: NOW, maxRenewals: 2, hasWaitingHolds: false };

  test('allows a first renewal', () => {
    expect(checkRenewal(loan(), opts)).toEqual({ ok: true });
  });

  test('refuses a returned loan', () => {
    expect(checkRenewal(loan({ status: 'returned' }), opts).ok).toBe(false);
  });

  test('refuses an overdue loan', () => {
    expect(checkRenewal(loan({ dueAt: new Date('2026-11-20') }), opts).reason).toMatch(/Overdue/);
  });

  test('refuses after the renewal limit', () => {
    expect(checkRenewal(loan({ renewals: 2 }), opts).reason).toBe('This loan has already been renewed 2 times');
  });

  test('allows the last renewal (one below the limit)', () => {
    expect(checkRenewal(loan({ renewals: 1 }), opts).ok).toBe(true);
  });

  test('refuses when someone is waiting in the holds queue', () => {
    expect(checkRenewal(loan(), { ...opts, hasWaitingHolds: true }).reason).toMatch(/waiting/);
  });

  test('a renewal adds a full loan period to the current due date', () => {
    expect(renewedDueDate(loan(), 14).toISOString()).toBe('2026-12-15T10:00:00.000Z');
  });
});

describe('checkBasketAdd', () => {
  const base = {
    basketItems: [],
    bookId: 8,
    activeLoanBookIds: [],
    maxActiveLoans: 5,
    book: book(),
    hasReadyHold: false
  };

  test('allows an available book', () => {
    expect(checkBasketAdd(base)).toEqual({ ok: true });
  });

  test('refuses a duplicate in the basket', () => {
    expect(checkBasketAdd({ ...base, basketItems: [{ bookId: 8 }] }).reason).toBe('This book is already in your basket');
  });

  test('refuses a book the member already has on loan', () => {
    expect(checkBasketAdd({ ...base, activeLoanBookIds: [8] }).reason).toBe('You already have this book on loan');
  });

  test('counts loans AND basket items against the limit', () => {
    const result = checkBasketAdd({
      ...base,
      activeLoanBookIds: [1, 2, 3],
      basketItems: [{ bookId: 4 }, { bookId: 5 }]
    });
    expect(result.reason).toMatch(/Loan limit reached/);
  });

  test('allows the fifth book (one below the limit)', () => {
    expect(checkBasketAdd({ ...base, activeLoanBookIds: [1, 2, 3], basketItems: [{ bookId: 4 }] }).ok).toBe(true);
  });

  test('refuses a book with no copies and suggests a hold', () => {
    const result = checkBasketAdd({ ...base, book: book({ available_copies: 0 }) });
    expect(result).toMatchObject({ ok: false, status: 409, canPlaceHold: true });
  });

  test('allows a book with no shelf copies when the member has a ready hold', () => {
    expect(checkBasketAdd({ ...base, book: book({ available_copies: 0 }), hasReadyHold: true }).ok).toBe(true);
  });
});

describe('checkHoldRequest', () => {
  const base = {
    book: book({ available_copies: 0 }),
    openHolds: [],
    activeLoanBookIds: [],
    maxHolds: 3,
    memberId: 4
  };

  test('allows a hold when every copy is out', () => {
    expect(checkHoldRequest(base)).toEqual({ ok: true });
  });

  test('refuses a hold when copies are on the shelf', () => {
    expect(checkHoldRequest({ ...base, book: book() }).reason).toMatch(/borrow it instead/);
  });

  test('refuses a hold on a book the member already has', () => {
    expect(checkHoldRequest({ ...base, activeLoanBookIds: [8] }).ok).toBe(false);
  });

  test('refuses a second hold on the same book', () => {
    expect(checkHoldRequest({ ...base, openHolds: [{ bookId: 8, memberId: 4 }] }).reason)
      .toBe('You already have a hold on this book');
  });

  test('refuses past the hold limit', () => {
    const openHolds = [1, 2, 3].map((bookId) => ({ bookId, memberId: 4 }));
    expect(checkHoldRequest({ ...base, openHolds }).reason).toMatch(/Hold limit reached/);
  });
});

describe('queuePosition', () => {
  const waiting = [
    { createdAt: new Date('2026-11-20') },
    { createdAt: new Date('2026-11-21') },
    { createdAt: new Date('2026-11-22') }
  ];

  test('the earliest hold is number 1', () => {
    expect(queuePosition({ status: 'waiting', createdAt: new Date('2026-11-20') }, waiting)).toBe(1);
  });

  test('the latest of three is number 3', () => {
    expect(queuePosition({ status: 'waiting', createdAt: new Date('2026-11-22') }, waiting)).toBe(3);
  });

  test('a ready hold has no queue position', () => {
    expect(queuePosition({ status: 'ready', createdAt: new Date() }, waiting)).toBeNull();
  });
});

test('parsePositiveInt', () => {
  expect([parsePositiveInt('3'), parsePositiveInt(3), parsePositiveInt('0'), parsePositiveInt('a')])
    .toEqual([3, 3, null, null]);
});
