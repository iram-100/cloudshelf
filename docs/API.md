# API reference

Every request goes to the gateway on port **8000**. "Who" is the gateway rule. The services check ownership a second time (defence in depth).

Auth: send `Authorization: Bearer <token>` from `POST /api/auth/login`. Errors always look like `{ "error": "..." }` with a matching HTTP status.

| Status | Meaning |
|---|---|
| 400 | bad input |
| 401 | no or invalid token |
| 403 | not allowed |
| 404 | not found |
| 409 | conflict (no copies left, limit reached, already done) |
| 429 | too many login attempts |
| 503 | a service is down |

## Accounts (member-service)

| Method and path | Who | Body / query | Success |
|---|---|---|---|
| `POST /api/auth/register` | anyone | `{full_name, email, password (8+), phone?}` | 201 `{message, memberId}` |
| `POST /api/auth/login` | anyone | `{email, password}` | 200 `{token, role, memberId, fullName, email}` |
| `GET /api/members/:memberId` | that member, or librarian/admin | | 200 member (never the password hash) |
| `GET /api/admin/members` | admin | | 200 `{members: [...]}` |
| `GET /api/admin/stats` | admin | | 200 `{totalMembers, byRole}` |
| `PATCH /api/admin/members/:id/role` | admin | `{role: member\|librarian\|admin}` | 200; the member must log in again |

## Catalogue (catalog-service)

| Method and path | Who | Body / query | Success |
|---|---|---|---|
| `GET /api/books` | anyone | `?q=` (2+ chars, title/author/ISBN) `&genre=&available=true&page=&limit=` (max 50) | 200 `{data, meta: {total, page, limit}}` |
| `GET /api/books/:id` | anyone | | 200 `{data}` |
| `GET /api/books/isbn/:isbn` | anyone | hyphens allowed, check digit verified | 200 `{data}` |
| `GET /api/books/genre/:genre` | anyone | | 200 `{data}` |
| `GET /api/genres` | anyone | | 200 genres with title and copy counts |
| `POST /api/books` | librarian, admin | `{isbn, title, author, genre_id, shelf_location ("TEC-04"), total_copies?, publish_year?, publisher?, description?}` | 201 `{data}` |
| `PATCH /api/books/:id` | librarian, admin | any of `{total_copies, shelf_location, description}` | 200; 409 if fewer copies than are out |
| `DELETE /api/books/:id` | librarian, admin | | 200; 409 while a copy is on loan or on hold |

## Borrowing (loan-service)

| Method and path | Who | Body | Success |
|---|---|---|---|
| `GET /api/basket/:memberId` | that member | | 200 `{items, count, expiresInSeconds}` |
| `POST /api/basket/:memberId/items` | that member | `{bookId}` | 201 basket; 409 with `canPlaceHold: true` if no copies |
| `DELETE /api/basket/:memberId/items/:bookId` | that member | | 200 basket |
| `DELETE /api/basket/:memberId` | that member | | 200 empty basket |
| `POST /api/loans` | any member (identity from the token) | `{}` | 201 `{checkoutId, loans, unavailable}` |
| `GET /api/loans/member/:memberId` | that member, or staff | `?status=active\|returned` | 200 `{loans}` with `isOverdue`, `daysOverdue` |
| `POST /api/loans/:loanId/renew` | the borrower, or staff | | 200 `{renewalsLeft, loan}`; 409 if overdue, at the limit, or someone is waiting |
| `POST /api/loans/:loanId/return` | the borrower, or staff | | 200 `{returnedLate, loan}` |
| `GET /api/loans/overdue` | librarian, admin | | 200 `{count, loans}` |
| `GET /api/loans/stats` | librarian, admin | | 200 `{active, overdue, returned, holds}` |
| `POST /api/holds` | any member | `{bookId}` | 201 `{hold}` with `queuePosition` |
| `GET /api/holds/member/:memberId` | that member, or staff | | 200 `{holds}` |
| `GET /api/holds/book/:bookId` | librarian, admin | | 200 queue for a title |
| `DELETE /api/holds/:holdId` | the member, or staff | | 200 |

## Gateway

| Path | Who | Returns |
|---|---|---|
| `GET /health` | anyone | gateway status and version |
| `GET /api/admin/metrics` | admin | Prometheus text format |
| `GET /api/admin/metrics/json` | admin | the same, as JSON (used by `/dashboard`) |
| `/` and `/dashboard` | anyone (the dashboard asks for an admin login) | web pages |

Every service also answers `GET /health` inside the network, which Compose uses for its health checks. The `/internal/books/:id/take-copy` and `/return-copy` routes exist only between the loan and catalogue services. The gateway never routes them.

## Try it with curl

```bash
B=http://localhost:8000
curl -s -X POST $B/api/auth/register -H 'Content-Type: application/json' \
  -d '{"full_name":"Emily Carter","email":"emily@example.com","password":"Library123"}'
TOKEN=$(curl -s -X POST $B/api/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"emily@example.com","password":"Library123"}' | python3 -c "import sys,json;print(json.load(sys.stdin)['token'])")
ME=$(curl -s -X POST $B/api/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"emily@example.com","password":"Library123"}' | python3 -c "import sys,json;print(json.load(sys.stdin)['memberId'])")

curl -s "$B/api/books?q=clean"                                             # search
curl -s -X POST $B/api/basket/$ME/items -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"bookId":8}'                    # add Clean Code
curl -s -X POST $B/api/loans -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{}'                              # borrow
curl -s $B/api/loans/member/$ME -H "Authorization: Bearer $TOKEN"          # my loans
```
