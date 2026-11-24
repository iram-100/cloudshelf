#!/usr/bin/env bash
# ════════════════════════════════════════════════════════════════
# CloudShelf end-to-end smoke test. Runs real requests through the
# gateway against the running stack and prints PASS/FAIL per check.
#
#   ./scripts/smoke-test.sh                 (stack must be up)
#   BASE=http://192.168.56.10:8000 ./scripts/smoke-test.sh
#
# It creates fresh test members each run and returns every book it
# borrows, so it can be run again and again.
# ════════════════════════════════════════════════════════════════
set -uo pipefail
cd "$(dirname "$0")/.."

BASE="${BASE:-http://localhost:8000}"
PY="$(command -v python3 >/dev/null && python3 -c 1 2>/dev/null && echo python3 || echo python)"
RUN="$(date +%s)$RANDOM"
PASS=0
FAIL=0

# Admin login comes from .env (created by scripts/make-env.sh)
ADMIN_EMAIL="${ADMIN_EMAIL:-$(grep '^ADMIN_EMAIL=' .env | cut -d= -f2-)}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-$(grep '^ADMIN_PASSWORD=' .env | cut -d= -f2-)}"

green() { printf '\033[32m%s\033[0m\n' "$1"; }
red()   { printf '\033[31m%s\033[0m\n' "$1"; }
step()  { printf '\n\033[1m── %s\033[0m\n' "$1"; }

# req METHOD PATH [TOKEN] [JSON_BODY] [EXTRA_HEADER]  -> sets $CODE and $BODY
req() {
  local method="$1" path="$2" token="${3:-}" body="${4:-}" extra="${5:-}"
  local args=(-s -o /tmp/cloudshelf_body -w '%{http_code}' -X "$method" "$BASE$path")
  [ -n "$token" ] && args+=(-H "Authorization: Bearer $token")
  [ -n "$body" ]  && args+=(-H 'Content-Type: application/json' -d "$body")
  [ -n "$extra" ] && args+=(-H "$extra")
  CODE="$(curl "${args[@]}")"
  BODY="$(cat /tmp/cloudshelf_body)"
}

# json EXPRESSION  -> reads $BODY, prints the value (python expression on `d`)
json() { printf '%s' "$BODY" | "$PY" -c "import sys,json; d=json.load(sys.stdin); print($1)" 2>/dev/null; }

expect() {  # expect DESCRIPTION EXPECTED_CODE
  if [ "$CODE" = "$2" ]; then
    green "PASS  $1 ($CODE)"; PASS=$((PASS + 1))
  else
    red "FAIL  $1 (expected $2, got $CODE)  $BODY"; FAIL=$((FAIL + 1))
  fi
}

check() {   # check DESCRIPTION ACTUAL EXPECTED
  if [ "$2" = "$3" ]; then
    green "PASS  $1 ($2)"; PASS=$((PASS + 1))
  else
    red "FAIL  $1 (expected $3, got $2)"; FAIL=$((FAIL + 1))
  fi
}

register_and_login() {  # register_and_login NAME EMAIL -> sets TOKEN and ID
  req POST /api/auth/register "" "{\"full_name\":\"$1\",\"email\":\"$2\",\"password\":\"Library123\"}"
  req POST /api/auth/login "" "{\"email\":\"$2\",\"password\":\"Library123\"}"
  TOKEN="$(json "d['token']")"
  ID="$(json "d['memberId']")"
}

# A random but valid ISBN-13 (978 prefix + correct check digit)
random_isbn() {
  "$PY" -c "
import random
d=[9,7,8]+[random.randint(0,9) for _ in range(9)]
s=sum(x*(1 if i%2==0 else 3) for i,x in enumerate(d))
print(''.join(map(str,d))+str((10-s%10)%10))"
}

step "1. Health and public catalogue"
req GET /health;                       expect "gateway /health" 200
req GET /api/books;                    expect "browse books without logging in" 200
check "sample books loaded" "$( [ "$(json "d['meta']['total']")" -ge 17 ] && echo yes || echo no)" yes
req GET /api/genres;                   expect "list genres" 200
req GET "/api/books?q=orwell";         expect "search by author" 200
check "search finds 1984" "$(json "d['data'][0]['title']")" "1984"
req GET /api/books/genre/Technology;   expect "books in one genre" 200
req GET /api/books/isbn/978-0-13-235088-4; expect "look up by ISBN with hyphens" 200
req GET /api/books/isbn/9780132350885; expect "mistyped ISBN is rejected" 400
req POST /internal/books/1/take-copy;  expect "internal routes are not exposed" 404
req GET /api/payments;                 expect "unknown route answered by gateway" 404

step "2. Accounts, login and roles"
register_and_login "Emily Carter" "emily.$RUN@example.com"; EMILY="$TOKEN"; EMILY_ID="$ID"
check "Emily logged in and got a token" "$( [ ${#EMILY} -gt 20 ] && echo yes || echo no)" yes
register_and_login "James Wilson" "james.$RUN@example.com"; JAMES="$TOKEN"; JAMES_ID="$ID"
req POST /api/auth/register "" "{\"full_name\":\"Emily Again\",\"email\":\"emily.$RUN@example.com\",\"password\":\"Library123\"}"
expect "duplicate email" 409
req POST /api/auth/register "" "{\"full_name\":\"Sneaky\",\"email\":\"sneaky.$RUN@example.com\",\"password\":\"Library123\",\"role\":\"admin\"}"
expect "register (role field sent)" 201
req POST /api/auth/login "" "{\"email\":\"sneaky.$RUN@example.com\",\"password\":\"Library123\"}"
check "a role in the register body is ignored" "$(json "d['role']")" "member"
req POST /api/auth/login "" "{\"email\":\"emily.$RUN@example.com\",\"password\":\"WrongPass1\"}"
expect "wrong password" 401
req POST /api/auth/login "" "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}"
expect "admin login (account created from .env)" 200
ADMIN="$(json "d['token']")"

register_and_login "Oliver Bennett" "oliver.$RUN@example.com"; OLIVER_ID="$ID"
req PATCH "/api/admin/members/$OLIVER_ID/role" "$ADMIN" '{"role":"librarian"}'
expect "admin promotes Oliver to librarian" 200
req PATCH "/api/admin/members/$OLIVER_ID/role" "$ADMIN" '{"role":"superuser"}'
expect "unknown role rejected" 400
req POST /api/auth/login "" "{\"email\":\"oliver.$RUN@example.com\",\"password\":\"Library123\"}"
OLIVER="$(json "d['token']")"
check "Oliver's new token carries the librarian role" "$(json "d['role']")" "librarian"
HOLD_JSON="{\"isbn\":\"$(random_isbn)\",\"title\":\"Holds Test Book $RUN\",\"author\":\"Test Author\",\"genre_id\":2,\"shelf_location\":\"SCI-09\",\"total_copies\":1}"
req POST /api/books "$OLIVER" "$HOLD_JSON"; expect "librarian adds a one-copy book for the holds test" 201
HB="$(json "d['data']['id']")"

step "3. Security checks"
req GET "/api/basket/$EMILY_ID";                    expect "basket without a token" 401
req GET "/api/basket/$JAMES_ID" "$EMILY";           expect "Emily opening James's basket" 403
req GET "/api/members/$EMILY_ID" "${EMILY}x";       expect "tampered token" 401
req GET /api/admin/members "$EMILY" "" "x-member-role: admin"; expect "forged x-member-role header" 403
req GET /api/admin/members "$OLIVER";               expect "librarian on an admin route" 403
req GET /api/admin/members "$ADMIN";                expect "admin lists members" 200
req GET "/api/members/$EMILY_ID" "$OLIVER";         expect "librarian looks a member up" 200
req GET "/api/members/$EMILY_ID" "$EMILY";          expect "Emily reads her own profile" 200
check "profile never contains password_hash" "$(printf '%s' "$BODY" | grep -c password_hash)" 0

step "4. Basket -> checkout -> renew -> return  (Clean Code, book 8)"
req POST "/api/basket/$EMILY_ID/items" "$EMILY" '{"bookId":8}';  expect "add Clean Code to basket" 201
req POST "/api/basket/$EMILY_ID/items" "$EMILY" '{"bookId":8}';  expect "same book twice" 409
req POST "/api/basket/$EMILY_ID/items" "$EMILY" '{"bookId":99999}'; expect "book that does not exist" 404
req POST /api/loans "$EMILY" '{}';                               expect "checkout" 201
LOAN8="$(json "d['loans'][0]['_id']")"
req GET "/api/basket/$EMILY_ID" "$EMILY"
check "basket is empty after checkout" "$(json "d['count']")" 0
req GET "/api/loans/member/$EMILY_ID?status=active" "$EMILY";   expect "Emily's active loans" 200
check "one active loan" "$(json "len(d['loans'])")" 1
req GET "/api/loans/member/$EMILY_ID" "$JAMES";                 expect "James reading Emily's loans" 403
req POST "/api/loans/$LOAN8/renew" "$JAMES";                    expect "James renewing Emily's loan" 403
req POST "/api/loans/$LOAN8/renew" "$EMILY";                    expect "Emily renews" 200
check "renewals left" "$(json "d['renewalsLeft']")" 1
req POST "/api/loans/$LOAN8/return" "$EMILY";                   expect "Emily returns Clean Code" 200
req POST "/api/loans/$LOAN8/return" "$EMILY";                   expect "returning twice" 409

# Two different books added at the same moment must both stay in the basket
for b in 9 10; do
  curl -s -o /dev/null -X POST "$BASE/api/basket/$EMILY_ID/items" \
    -H "Authorization: Bearer $EMILY" -H 'Content-Type: application/json' -d "{\"bookId\":$b}" &
done
wait
req GET "/api/basket/$EMILY_ID" "$EMILY"
check "two parallel adds keep both books" "$(json "d['count']")" 2
req DELETE "/api/basket/$EMILY_ID/items/10" "$EMILY";           expect "remove one book from the basket" 200

# Two checkouts fired at the same moment must borrow the book only once
for n in 1 2; do
  curl -s -o /dev/null -w '%{http_code}\n' -X POST "$BASE/api/loans" \
    -H "Authorization: Bearer $EMILY" -H 'Content-Type: application/json' -d '{}' > "/tmp/cloudshelf_race_$n" &
done
wait
RACE_CREATED="$(cat /tmp/cloudshelf_race_1 /tmp/cloudshelf_race_2 | grep -c '^201$')"
check "double-click checkout creates exactly one checkout" "$RACE_CREATED" 1
req GET "/api/loans/member/$EMILY_ID?status=active" "$EMILY"
check "only one active loan of that book" "$(json "len([l for l in d['loans'] if l['bookId']==9])")" 1
RACE_LOAN="$(json "[l['_id'] for l in d['loans'] if l['bookId']==9][0]")"
req POST "/api/loans/$RACE_LOAN/return" "$EMILY";               expect "return it again" 200

step "5. Holds queue  (a one-copy test book)"
req POST "/api/basket/$EMILY_ID/items" "$EMILY" "{\"bookId\":$HB}"; expect "Emily adds the one-copy book" 201
req POST /api/loans "$EMILY" '{}';                              expect "Emily borrows the only copy" 201
LOAN7="$(json "d['loans'][0]['_id']")"
req GET "/api/books/$HB"
check "no copies left on the shelf" "$(json "d['data']['available_copies']")" 0
req POST "/api/basket/$JAMES_ID/items" "$JAMES" "{\"bookId\":$HB}"; expect "James cannot borrow it" 409
check "...and is told he can place a hold" "$(json "d['canPlaceHold']")" True
req POST /api/holds "$JAMES" "{\"bookId\":$HB}";                    expect "James places a hold" 201
check "James is first in the queue" "$(json "d['hold']['queuePosition']")" 1
HOLD="$(json "d['hold']['_id']")"
req POST /api/holds "$JAMES" "{\"bookId\":$HB}";                    expect "second hold on the same book" 409
req POST /api/holds "$EMILY" '{"bookId":8}';                    expect "hold on a book that is on the shelf" 409
req POST "/api/loans/$LOAN7/renew" "$EMILY";                    expect "Emily cannot renew (James waiting)" 409
req POST "/api/loans/$LOAN7/return" "$EMILY";                   expect "Emily returns it" 200
check "copy set aside for the queue" "$(json "'set aside' in d['message']")" True
req GET "/api/books/$HB"
check "set-aside copy is not back on the shelf" "$(json "d['data']['available_copies']")" 0
req GET "/api/holds/member/$JAMES_ID" "$JAMES"
check "James's hold is ready to collect" "$(json "d['holds'][0]['status']")" ready
req POST "/api/basket/$JAMES_ID/items" "$JAMES" "{\"bookId\":$HB}"; expect "James can now add it" 201
req POST /api/loans "$JAMES" '{}';                              expect "James borrows his held copy" 201
JLOAN7="$(json "d['loans'][0]['_id']")"
check "loan is marked as via hold" "$(json "d['loans'][0]['viaHold']")" True
req GET "/api/holds/member/$JAMES_ID" "$JAMES"
check "hold is fulfilled" "$(json "d['holds'][0]['status']")" fulfilled
req POST "/api/loans/$JLOAN7/return" "$OLIVER";                 expect "librarian checks James's book back in" 200
req GET "/api/books/$HB"
check "copy back on the shelf" "$(json "d['data']['available_copies']")" 1
req DELETE "/api/books/$HB" "$OLIVER";   expect "withdraw the holds test book" 200

step "6. Librarian tools"
req GET /api/loans/overdue "$OLIVER";   expect "librarian sees overdue loans" 200
req GET /api/loans/overdue "$EMILY";    expect "member blocked from overdue report" 403
req GET /api/loans/stats "$OLIVER";     expect "librarian stats" 200
NEW_ISBN="$(random_isbn)"
BOOK_JSON="{\"isbn\":\"$NEW_ISBN\",\"title\":\"Smoke Test Book $RUN\",\"author\":\"Test Author\",\"genre_id\":3,\"shelf_location\":\"TEC-09\",\"total_copies\":2}"
req POST /api/books "$EMILY" "$BOOK_JSON";  expect "member cannot add a book" 403
req POST /api/books "$OLIVER" "$BOOK_JSON"; expect "librarian adds a book" 201
NEW_ID="$(json "d['data']['id']")"
req PATCH "/api/books/$NEW_ID" "$OLIVER" '{"total_copies":3,"shelf_location":"tec-08"}'; expect "librarian edits copies and shelf" 200
check "available copies follow the new total" "$(json "d['data']['available_copies']")" 3
req POST /api/books "$OLIVER" "$BOOK_JSON"; expect "same ISBN twice" 409
req DELETE "/api/books/$NEW_ID" "$EMILY";   expect "member cannot withdraw a book" 403
req DELETE "/api/books/$NEW_ID" "$OLIVER";  expect "librarian withdraws the test book" 200
req GET "/api/books/$NEW_ID";               expect "withdrawn book is gone" 404

step "7. Monitoring"
req GET /api/admin/metrics "$EMILY";    expect "member blocked from metrics" 403
req GET /api/admin/metrics "$ADMIN";    expect "admin reads Prometheus metrics" 200
check "checkout counter is present" "$(printf '%s' "$BODY" | grep -c 'cloudshelf_loan_events_total{event="checkout"}')" 1
req GET /api/admin/stats "$ADMIN";      expect "admin member stats" 200
req GET /dashboard;                     expect "dashboard page served" 200
req GET /;                              expect "member site served" 200

printf '\n\033[1m%s passed, %s failed\033[0m\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
