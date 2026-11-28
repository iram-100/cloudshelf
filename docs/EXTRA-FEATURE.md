# Part C extra feature: the holds queue

**Choice:** option 2 of Part C, *"implement one additional feature not covered in the labs with written justification of its design."*

## The problem

CloudEats never runs out: a kitchen cooks another plate. A library does run out. *Cosmos* has one copy, and while it is on loan nobody else can borrow it. Without a queue, a member has to keep checking the catalogue and hope to be first after it comes back. That is unfair, because whoever refreshes at the right moment wins. It is also wasteful: a returned copy can sit unnoticed on the shelf while the people who wanted it have given up.

Real libraries solve this with **holds** (reservations). It is the one library behaviour CloudEats had no equivalent for, and none of the labs built a queue, so it is the extra feature.

## What it does

1. Every copy of a title is out, so the member clicks **Place hold** and joins a first-come queue. They see their position: "You are number 2 in the queue".
2. When a copy comes back, it **does not go back on the shelf**. It is set aside for the first person in the queue, whose hold becomes `ready` for 3 days (`HOLD_PICKUP_DAYS`).
3. While a hold is ready, that member, and only that member, can borrow the set-aside copy, even though the catalogue shows 0 on the shelf.
4. If they don't collect it in time, the hold `expires` and the copy passes to the next person in the queue. If nobody is waiting, it goes back on the shelf.
5. While anyone is waiting, the current borrower **cannot renew**. Otherwise one borrower could keep the book forever.
6. A member or a librarian can cancel a hold. Cancelling a ready hold passes its copy on.

```
          place hold                copy returned            member borrows it
 (none) ────────────► waiting ─────────────────────► ready ─────────────────────► fulfilled
                         │                              │
                         │ cancel                       │ not collected in 3 days
                         ▼                              ▼
                     cancelled                       expired ──► copy goes to the next "waiting"
                                                                 hold, or back on the shelf
```

## Design decisions and why

| Decision | Why |
|---|---|
| **Holds live in MongoDB** (`holds` collection), not Redis | A hold can last weeks and must survive restarts: it is a permanent record, like a loan. Redis is used for data that may expire (the basket). Same split as Lab 4.2. |
| **Holds live in the loan service**, not a fourth service | Holds and loans change together (a return feeds the queue, a checkout fulfils a hold, a renewal checks the queue). Putting them in separate services would turn every return into a distributed transaction. The service boundary follows the data that changes together. |
| **The set-aside copy stays out of `available_copies`** | The catalogue's count stays honest: "0 on the shelf" is true, because the copy is on the hold shelf, not the open shelf. No extra column was needed in MySQL. |
| **`findOneAndUpdate` with `sort: {createdAt: 1}`** to pick who gets a returned copy | It is one atomic step in MongoDB. Two returns at the same moment can never give the same waiting member two copies, or skip anyone. |
| **A unique partial index** `{memberId, bookId}` where `open: true` | The rule "one open hold per member per title" is enforced by the database. A double-clicked "Place hold" gets a clean 409 instead of a duplicate. |
| **`open: true/false` field** instead of indexing on status | MongoDB partial indexes support simple equality reliably, so one boolean marks "waiting or ready". |
| **Expiry runs in two places**: a sweep every 60 s, plus before every checkout and hold request | The sweep means copies move on even when nobody is using the site. The on-demand check means a request never sees a stale "ready" hold. Both call the same function, and it is safe to run twice. |
| **The sweep also repairs**: it retries copies the catalogue missed (`pending_restocks`), moves shelf copies to waiting members, and cancels holds on withdrawn books | Each step is independent and safe to repeat, so an outage or a crash can delay the library's state but never corrupt it. |
| **Queue position is calculated, not stored** | Storing positions would mean renumbering everyone when someone cancels. Counting the waiting holds created earlier is always correct. |
| **Limits**: 3 open holds per member, only when no copies are on the shelf | Stops one member reserving the whole catalogue, and stops holds being used to skip the normal borrowing flow. |

## Where the code is

| Part | File |
|---|---|
| Queue logic (allocate a returned copy, expire, claim, roll back) | `services/loan-service/src/holds.js` |
| Rules (may this member place a hold? queue position, renewal blocked) | `services/loan-service/src/rules.js` (`checkHoldRequest`, `queuePosition`, `checkRenewal`) |
| Routes | `services/loan-service/src/routes/holds.js` |
| Hooks into return and checkout | `services/loan-service/src/routes/loans.js` (`allocateFreedCopy`, `claimReadyHold`) |
| Gateway rules | `/api/holds` needs a login; `/api/holds/book/:bookId` (who is waiting) is staff only |
| UI | "My holds" tab, "Place hold" button on books with no copies |
| Metrics | `cloudshelf_loan_events_total{event="hold_placed"}` |

## How it is tested

- **Unit** (`__tests__/unit/holds.test.js`, `rules.test.js`): the oldest waiting hold gets the copy; other titles are untouched; an uncollected copy passes to the next member; a hold inside its pickup window is kept; only the right member can claim a ready copy; a rollback restores the hold; queue positions; the hold limit; no hold while copies are on the shelf.
- **End to end** (`scripts/smoke-test.sh`, section 5), on the real stack. A librarian first adds a one-copy test book, so the test never depends on existing data, and withdraws it at the end:
  1. Emily borrows the only copy.
  2. James can't borrow it and is offered a hold, then becomes number 1 in the queue.
  3. Emily can't renew, then returns the book.
  4. The copy is set aside rather than shelved, and James's hold becomes ready.
  5. James borrows it (`viaHold: true`) and his hold is fulfilled.
  6. A librarian checks it back in, and the copy is back on the shelf.

## Demo script (2 minutes)

1. Log in as member A. Borrow *Cosmos* (book 7, one copy).
2. In a private window, log in as member B. *Cosmos* says "All copies out", so click **Place hold**: "number 1 in the queue".
3. Member A: **My loans** → **Renew** is refused because someone is waiting. Click **Return**: "set aside for the next member".
4. Member B: **My holds** shows "Ready to collect". Add *Cosmos* to the basket and **Borrow all**.

## Limits I know about

- There are no notifications. A member sees a ready hold when they open "My holds", and a real system would email them. That is the natural next step: an event on `ready` consumed by a notification service.
- Expiry depends on the loan service running. If it is down for days, holds expire late, though still in order, when it starts again.
- If a librarian **adds** copies while people are waiting, the new copies sit on the open shelf until the next sweep, up to 60 seconds. The sweep then moves them to the queue. The catalogue service does not know about holds, so a "copies added" event from it would make this instant.
- MySQL (stock) and MongoDB (loans, holds) are separate databases, so they cannot share one transaction. Consistency comes from three things:
  - Atomic single-row updates.
  - Compensation: copies are put back if a checkout fails part-way.
  - The `pending_restocks` collection: if the catalogue is unreachable at the moment a copy comes free, the copy is written down there and the sweep puts it back on the shelf once the catalogue answers again. Tested live by stopping `catalog-service`, returning a book, and starting it again.
