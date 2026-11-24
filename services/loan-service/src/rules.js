// Library lending rules as pure functions (no database), so every rule
// has a unit test. Numbers come in as arguments; defaults live in config.js.

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const STAFF_ROLES = ['librarian', 'admin'];

const addDays = (date, days) => new Date(new Date(date).getTime() + days * MS_PER_DAY);

const isStaff = (role) => STAFF_ROLES.includes(role);

// A loan is overdue when it is still out and its due date has passed.
// Overdue is worked out when read, not stored, so it can never go stale.
function isOverdue(loan, now = new Date()) {
  return loan.status === 'active' && new Date(loan.dueAt) < now;
}

function daysOverdue(loan, now = new Date()) {
  if (!isOverdue(loan, now)) return 0;
  return Math.ceil((now - new Date(loan.dueAt)) / MS_PER_DAY);
}

function presentLoan(loan, now = new Date()) {
  return { ...loan, isOverdue: isOverdue(loan, now), daysOverdue: daysOverdue(loan, now) };
}

// Only the borrower or library staff may return or renew a loan.
function canActOnLoan(loan, memberId, role) {
  return isStaff(role) || loan.memberId === memberId;
}

// Renewal rules: still out, not overdue, under the renewal limit,
// and nobody else is waiting in the holds queue for this title.
function checkRenewal(loan, { now = new Date(), maxRenewals, hasWaitingHolds }) {
  if (loan.status !== 'active') {
    return { ok: false, reason: 'Only books that are still on loan can be renewed' };
  }
  if (isOverdue(loan, now)) {
    return { ok: false, reason: 'Overdue books cannot be renewed. Please return it to the library' };
  }
  if (loan.renewals >= maxRenewals) {
    return { ok: false, reason: `This loan has already been renewed ${maxRenewals} times` };
  }
  if (hasWaitingHolds) {
    return { ok: false, reason: 'Another member is waiting for this book, so it cannot be renewed' };
  }
  return { ok: true };
}

// A renewal adds a full loan period to the current due date
const renewedDueDate = (loan, loanDays) => addDays(loan.dueAt, loanDays);

// Can this book go into the member's borrowing basket?
function checkBasketAdd({ basketItems, bookId, activeLoanBookIds, maxActiveLoans, book, hasReadyHold }) {
  if (basketItems.some((item) => item.bookId === bookId)) {
    return { ok: false, status: 409, reason: 'This book is already in your basket' };
  }
  if (activeLoanBookIds.includes(bookId)) {
    return { ok: false, status: 409, reason: 'You already have this book on loan' };
  }
  if (activeLoanBookIds.length + basketItems.length >= maxActiveLoans) {
    return {
      ok: false,
      status: 409,
      reason: `Loan limit reached: members may have ${maxActiveLoans} books out at once`
    };
  }
  if (book.available_copies < 1 && !hasReadyHold) {
    return {
      ok: false,
      status: 409,
      reason: 'No copies on the shelf. Place a hold to join the queue',
      canPlaceHold: true
    };
  }
  return { ok: true };
}

// Can this member join the queue for this book?
function checkHoldRequest({ book, openHolds, activeLoanBookIds, maxHolds, memberId }) {
  if (book.available_copies > 0) {
    return { ok: false, status: 409, reason: 'Copies are on the shelf, so borrow it instead of placing a hold' };
  }
  if (activeLoanBookIds.includes(book.id)) {
    return { ok: false, status: 409, reason: 'You already have this book on loan' };
  }
  if (openHolds.some((h) => h.bookId === book.id && h.memberId === memberId)) {
    return { ok: false, status: 409, reason: 'You already have a hold on this book' };
  }
  if (openHolds.filter((h) => h.memberId === memberId).length >= maxHolds) {
    return { ok: false, status: 409, reason: `Hold limit reached: at most ${maxHolds} open holds per member` };
  }
  return { ok: true };
}

// Position 1 = next in line. Only "waiting" holds count.
function queuePosition(hold, waitingHoldsForBook) {
  if (hold.status !== 'waiting') return null;
  const ahead = waitingHoldsForBook.filter(
    (h) => new Date(h.createdAt) < new Date(hold.createdAt)
  ).length;
  return ahead + 1;
}

function parsePositiveInt(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

module.exports = {
  MS_PER_DAY,
  STAFF_ROLES,
  addDays,
  isStaff,
  isOverdue,
  daysOverdue,
  presentLoan,
  canActOnLoan,
  checkRenewal,
  renewedDueDate,
  checkBasketAdd,
  checkHoldRequest,
  queuePosition,
  parsePositiveInt
};
