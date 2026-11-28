# Domain adaptation: CloudEats → CloudShelf

The brief: keep the CloudEats architecture, change the business. This page lists every renamed thing and every redesigned data model, with the reason for each change. It is the only place in the repository that still uses the old food-ordering names. They appear here so the mapping can be checked.

## 1. Why a library

A library looks like a shop on the surface: browse, pick, check out. Underneath it works differently, and every difference forces a real change to the data model rather than a rename:

| Food ordering | Library borrowing | Consequence for the design |
|---|---|---|
| A dish is cooked fresh; stock is not tracked | A title has a fixed number of **physical copies** | `books.total_copies` / `available_copies`, atomic stock updates, a CHECK constraint |
| An order is finished when it is delivered | A loan **comes back**: borrowed, maybe renewed, returned | one loan document per book with `dueAt`, `returnedAt`, `renewals` |
| The customer pays a price | Borrowing is **free**, but limited | no price or total anywhere; a per-member loan limit instead |
| If it's sold out, you order something else | If every copy is out, you **join a queue** | the holds queue (Part C extra feature) |
| Customer, owner, admin | **Member, librarian, admin** | the librarian manages the catalogue and sees overdue loans |

## 2. Names

| Layer | CloudEats | CloudShelf |
|---|---|---|
| Project / Compose network | `cloudeats-app`, `cloudeats-network` | `cloudshelf`, `cloudshelf-network` |
| Service (port 3001) | `user-service` | `member-service` |
| Service (port 3002) | `menu-service` | `catalog-service` |
| Service (port 3003) | `order-service` | `loan-service` |
| Containers | `cloudeats-db`, `cloudeats-mongo`, `cloudeats-redis`, ... | `cloudshelf-db`, `cloudshelf-mongo`, `cloudshelf-redis`, ... |
| MySQL database / user | `cloudeats_db` / `cloudeats_user` | `cloudshelf_db` / `cloudshelf_user` |
| MongoDB database | `cloudeats_db` | `cloudshelf_db` |
| Roles | `customer`, `owner`, `admin` | `member`, `librarian`, `admin` |
| JWT payload | `{ userId, email, name, role }` | `{ memberId, email, name, role }` |
| Trusted headers | `x-user-id`, `x-user-email`, `x-user-role` | `x-member-id`, `x-member-email`, `x-member-role` |
| Metrics | `cloudeats_logins_total`, `cloudeats_registrations_total` | `cloudshelf_logins_total`, `cloudshelf_registrations_total`, **new** `cloudshelf_loan_events_total` |
| Redis key | `cart:user{id}` | `basket:member{id}` (and `lock:checkout:member{id}`) |
| Unit-tested function | `validateRating()` (1 to 5 stars) | `validateIsbn()` (ISBN-13 check digit), `validateNewBook()`, `checkRenewal()`, `checkBasketAdd()`, ... |
| Log volumes | `user_logs` | `member_logs`, `catalog_logs`, `loan_logs`, `gateway_logs` |

### Routes

| CloudEats | CloudShelf | Notes |
|---|---|---|
| `POST /api/auth/register`, `/login` | same paths | "auth" is not food-specific; login now returns `memberId` and `role` |
| `GET /api/users/:id` | `GET /api/members/:memberId` | staff may look members up at the desk |
| `GET /api/menu` | `GET /api/books?q=&genre=&available=&page=&limit=` | search, filters and paging added |
| `GET /api/menu/:id` | `GET /api/books/:id` | |
| `GET /api/menu/category/:category` | `GET /api/books/genre/:genre` | |
| (none) | `GET /api/books/isbn/:isbn`, `GET /api/genres` | |
| (none) | `POST/PATCH/DELETE /api/books` | librarian or admin |
| `GET /api/cart/:userId` | `GET /api/basket/:memberId` | |
| `POST /api/cart/:userId/items {name, qty, price}` | `POST /api/basket/:memberId/items {bookId}` | no quantity, no price: one copy of a title per member |
| `POST /api/orders` | `POST /api/loans` | identity from the JWT, never the body |
| `GET /api/orders/user/:userId` | `GET /api/loans/member/:memberId` | |
| (none) | `POST /api/loans/:loanId/return`, `/renew`, `GET /api/loans/overdue`, `/stats` | |
| (none) | `POST /api/holds`, `GET /api/holds/member/:memberId`, `DELETE /api/holds/:holdId` | Part C |
| `GET/PATCH /api/admin/users...` | `GET/PATCH /api/admin/members...` | |

## 3. Data models

### MySQL

**`menu_items` → `books`.** A menu item was a name, a category, a price and a badge. A book needs a proper identifier and a stock of physical copies.

| CloudEats `menu_items` | CloudShelf `books` | Why |
|---|---|---|
| `id` | `id` | |
| | `isbn CHAR(13) UNIQUE` | the real-world identifier of a title; validated with its check digit |
| `name` | `title`, `author` | books are found by author as often as by title; both are indexed |
| `category` (free text) | `genre_id` → `genres(id)` | free text let "Drinks" and "drinks" become two categories; a foreign key cannot |
| `price DECIMAL` | *(removed)* | borrowing is free |
| `badge` ("Best Seller") | *(removed)* | |
| | `publisher`, `publish_year` | how a reader tells editions apart |
| | `shelf_location` (`TEC-04`) | where to find it in the building |
| | `total_copies`, `available_copies` + `CHECK (available <= total)` | the core of lending; the database itself refuses impossible stock |
| `description`, `created_at` | `description`, `created_at`, `updated_at` | |

**New table `genres`** (`id`, `name UNIQUE`, `description`): a lookup table, which also lets `GET /api/genres` show titles and copies per genre with a LEFT JOIN, the Lab 4.1 query style.

**`users` → `members`.** The same login fields (`email UNIQUE`, `password_hash`, `full_name`, `phone`), plus:
- `role ENUM('member','librarian','admin')` instead of customer/owner/admin.
- `max_active_loans` (default 5): a business rule that belongs to the person. A staff account could be allowed more without a code change.

**`orders` (MySQL) → removed.** In CloudEats, orders existed in two places: MySQL in Lab 3.2, then MongoDB from Lab 4.2. CloudShelf keeps a single source of truth: loans live only in MongoDB.

### MongoDB

**`orders` → `loans`.** A CloudEats order was one document holding many items, a total and a status. That shape breaks for a library: two books borrowed together are returned on different days and renewed separately. So a loan is **one document per book**, and books borrowed in the same checkout share a `checkoutId`:

```js
{
  _id, checkoutId,            // checkoutId groups books borrowed together
  memberId, bookId, isbn, title, author,   // title copied in: history still reads well if the book is withdrawn
  status: 'active' | 'returned',
  borrowedAt, dueAt, returnedAt,
  renewals: 0,
  viaHold: false,             // was this copy collected from the holds queue?
  statusHistory: [{ status: 'borrowed'|'renewed'|'returned', at, ... }]
}
```

- `total` and item `qty`/`price` are gone.
- `dueAt` is new, set to `LOAN_DAYS` from borrowing.
- **"Overdue" is not stored**: it is worked out when read (`status == 'active' && dueAt < now`), so it can never go stale.
- Indexes:
  - `{memberId, borrowedAt}` for a member's history.
  - `{status, dueAt}` for the overdue report.
  - A **unique partial index** on `{memberId, bookId}` where `status: 'active'`: the database refuses a second active loan of the same title.

**New collection `holds`** (Part C): `{ memberId, bookId, title, status: waiting|ready|fulfilled|cancelled|expired, open, createdAt, readyAt, readyUntil, statusHistory }`. A unique partial index on `{memberId, bookId}` where `open: true` allows one open hold per title per member. See [EXTRA-FEATURE.md](EXTRA-FEATURE.md).

**New collection `pending_restocks`** (`{ bookId, createdAt, attempts, lastError }`): if the catalogue service cannot be reached at the moment a copy comes free, the copy is recorded here instead of being lost, and the loan service's sweep puts it back on the shelf once the catalogue answers.

### Redis

**`cart:user{id}` → `basket:member{id}`.** The idea is the same as the lab: temporary data with a one-hour expiry, which becomes permanent records at checkout. Two changes:

1. Items are `{bookId, title, author, isbn, addedAt}`: no `qty` (a member borrows one copy of a title) and no `price`.
2. **A Redis hash instead of one JSON string.** With a single string, two "add" clicks at the same moment both read the old basket and the second write erased the first book. This showed up during UI testing. `HSETNX` adds one field atomically, and `HDEL` removes one.

**New key `lock:checkout:member{id}`** (`SET NX EX 30`): makes checkout one-at-a-time per member, so a double click cannot get past the loan limit.

## 4. Behaviour that did not exist in CloudEats

| Rule | Where | Configured by |
|---|---|---|
| A loan lasts 14 days | `loan-service` | `LOAN_DAYS` |
| At most 5 books out (loans + basket) | `checkBasketAdd`, re-checked at checkout | `members.max_active_loans` |
| Renew up to 2 times; not when overdue; not when someone is waiting | `checkRenewal` | `MAX_RENEWALS` |
| Returning a book with a queue sets the copy aside for 3 days | `holds.js` | `HOLD_PICKUP_DAYS` |
| A title can only be withdrawn when every copy is on the shelf | `catalog-service` | |
| Taking the last copy is atomic (`UPDATE ... WHERE available_copies > 0`) | `catalog-service/src/queries.js` | |
| If saving loans fails, the taken copies are put back (saga-style compensation) | `routes/loans.js` | |

## 5. Proof that no food-ordering names remain in the code

```bash
git ls-files | grep -vE "package-lock.json|README.md|^docs/" \
  | xargs grep -niE "cloudeats|menu|food|restaurant|dish|\bcart\b|delivery|\bprice|rating|\border(s|ed)?\b|customer|\bowner\b" \
  | grep -viE "sort\(|ORDER BY|in order"
# (no output)
```

The SQL keyword `ORDER BY` and Mongo's `sort()` are the only "order" matches, and they are excluded on purpose.
