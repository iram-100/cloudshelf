# CloudShelf Library

**XDCS2054N Introduction to Cloud Computing · CloudEats Domain Migration assignment**
Student: Yasir Ahmed Iram (solo)

CloudShelf is a library book borrowing system. Members browse the catalogue, put books in a borrowing basket, check them out for 14 days, renew them, return them, and join a holds queue when every copy is out. Librarians manage the catalogue and see overdue loans. Admins manage roles and watch the system's metrics.

It is the CloudEats food ordering system from the labs, moved to a new business. **The architecture is the same:** three Node.js microservices behind an API gateway, MySQL + MongoDB + Redis, Docker Compose, JWT + role-based access, Winston logging, Prometheus metrics and a GitHub Actions CI/CD pipeline. **The business is different:** every table, document, field, key, service, route and test now speaks "library".

| Doc | What it covers |
|---|---|
| [docs/DOMAIN-ADAPTATION.md](docs/DOMAIN-ADAPTATION.md) | Everything renamed and redesigned, with the reasons |
| [docs/API.md](docs/API.md) | Every endpoint, who may call it, and example requests |
| [docs/EXTRA-FEATURE.md](docs/EXTRA-FEATURE.md) | Part C: the holds queue, and why it is designed this way |
| [docs/VM-SETUP.md](docs/VM-SETUP.md) | Building the Ubuntu VM from nothing (VirtualBox, Lab 1.1) |
| [docs/REFLECTION.md](docs/REFLECTION.md) | Part B reflection |

---

## Architecture

```
                         Browser / curl
                              │  only port 8000 is published
                              ▼
                  ┌───────────────────────┐
                  │      api-gateway      │  JWT check, roles, rate limit,
                  │        :8000          │  metrics, web pages
                  └──┬────────┬────────┬──┘
           /api/auth │        │ /api/books      │ /api/basket
        /api/members │        │ /api/genres     │ /api/loans
         /api/admin  │        │                 │ /api/holds
                     ▼        ▼                 ▼
           ┌──────────────┐ ┌──────────────┐ ┌──────────────┐
           │member-service│ │catalog-service│ │ loan-service │
           │    :3001     │ │    :3002     │ │    :3003     │
           └──────┬───────┘ └──────┬───────┘ └───┬──────┬───┘
                  │                │   calls ◄───┘      │
                  ▼                ▼  member + catalog  ▼
              ┌──────────── MySQL ───────────┐   ┌─────────┐ ┌─────────┐
              │ members │ genres │ books      │   │ MongoDB │ │  Redis  │
              └──────────────────────────────┘   │ loans   │ │ basket  │
                                                 │ holds   │ │ (1 h)   │
                                                 └─────────┘ └─────────┘
              all 7 containers share the private network "cloudshelf-network"
```

| Container | Was in CloudEats | Owns | Port |
|---|---|---|---|
| `api-gateway` | api-gateway | routing, JWT, roles, metrics, web pages | 8000 (published) |
| `member-service` | user-service | `members` table, login, roles | 3001 (internal) |
| `catalog-service` | menu-service | `genres` + `books` tables, copies on the shelf | 3002 (internal) |
| `loan-service` | order-service | Redis basket, MongoDB `loans` + `holds` | 3003 (internal) |
| `cloudshelf-db` | cloudeats-db | MySQL 8.4 | internal |
| `cloudshelf-mongo` | cloudeats-mongo | MongoDB 7 | internal |
| `cloudshelf-redis` | cloudeats-redis | Redis 8 | internal |

---

## Setup (step by step)

### What you need

- **The course VM:** Ubuntu Server 22.04 (or 24.04) in VirtualBox with 4 GB RAM or more, a NAT adapter for the internet and a Host-only adapter so Windows can reach it. If you don't have the VM yet, [docs/VM-SETUP.md](docs/VM-SETUP.md) walks through creating it from scratch.
- Docker Engine with the Compose plugin, plus Git. The one-shot script in Step 1 installs them for you.
- The app also runs unchanged under Docker Desktop on Windows or macOS.

### Option A: one command on a fresh Ubuntu VM

```bash
git clone https://github.com/<your-username>/cloudshelf.git ~/cloudshelf
cd ~/cloudshelf
./scripts/vm-setup.sh
```

The script installs Docker from Docker's official repository, creates `.env` with random secrets, builds and starts all 7 containers, and runs the smoke test. Skip to [Step 5](#step-5-use-it).

### Option B: by hand

#### Step 1: Install Docker (skip if `docker compose version` already works)

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl git python3 openssl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" | sudo tee /etc/apt/sources.list.d/docker.list
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker $USER     # then log out and back in
```

#### Step 2: Get the code

```bash
git clone https://github.com/<your-username>/cloudshelf.git ~/cloudshelf
cd ~/cloudshelf
```

#### Step 3: Create `.env`

```bash
./scripts/make-env.sh
```

This copies `.env.example` to `.env`, fills in random database passwords and a random 256-bit `JWT_SECRET`, and prints the admin login. `.env` is in `.gitignore` and never goes into Git. To set the values yourself, copy `.env.example` to `.env` and edit it instead.

#### Step 4: Start everything

```bash
docker compose up -d --build
docker compose ps
```

The first build takes a few minutes. Compose starts the containers in order: the three databases first, then `member-service` and `catalog-service` once MySQL is healthy, then `loan-service`, then the gateway. Wait until all 7 show `(healthy)`:

```
NAME                         STATUS
cloudshelf-api-gateway       Up 1 minute (healthy)
cloudshelf-catalog-service   Up 1 minute (healthy)
cloudshelf-db                Up 2 minutes (healthy)
cloudshelf-loan-service      Up 1 minute (healthy)
cloudshelf-member-service    Up 1 minute (healthy)
cloudshelf-mongo             Up 2 minutes (healthy)
cloudshelf-redis             Up 2 minutes (healthy)
```

#### Step 5: Use it

```bash
curl http://localhost:8000/health
curl "http://localhost:8000/api/books?q=orwell"
./scripts/smoke-test.sh          # 84 end-to-end checks, all should PASS
```

- Member site: **http://localhost:8000**. From Windows, use the VM's Host-only address instead, for example `http://192.168.56.10:8000`.
- Admin metrics dashboard: **http://localhost:8000/dashboard**
- Admin login: the `ADMIN_EMAIL` / `ADMIN_PASSWORD` values in `.env`. On a fresh database the member service creates this account itself.
- Making a librarian: register a normal account, then promote it as admin with `PATCH /api/admin/members/<id>/role` and `{"role":"librarian"}`. The admin page on the site does the same thing. The account must log in again to pick up the new role.

### Stopping and resetting

```bash
docker compose down        # stop, keep all data (volumes)
docker compose down -v     # stop and DELETE all data; init.sql runs again on next start
```

---

## Sample data

`database/mysql/init.sql` creates 4 genres and 17 books with real ISBN-13s (Fiction, Science, Technology, History). *Cosmos* (book 7) has a single copy, which makes it the easiest title to demo the holds queue with.

## Tests

| Layer | Command | What it proves |
|---|---|---|
| Unit (Jest) | `cd services/<service> && npm ci && npm test` | 158 tests: ISBN check digits, registration rules, loan limits, renewals, overdue maths, holds queue order and expiry, JWT/role middleware, metric labels |
| Coverage | `npm run test:coverage` | the build fails below 80% branches / 90% lines on the logic modules |
| End to end | `./scripts/smoke-test.sh` | 84 real requests through the gateway: every role, every attack in Labs 8.1/8.2, a full borrow, renew, return and hold cycle |

## CI/CD

[.github/workflows/ci.yml](.github/workflows/ci.yml) runs on every push and pull request:

1. **Unit tests**: Jest for all four services in parallel, with the coverage gates.
2. **Full stack smoke test**: builds the 7 containers on a GitHub runner with freshly generated secrets, waits for every health check, runs `smoke-test.sh`, then tears down.
3. **Deploy to VM** (pushes to `main` only): the Lab 7.2 self-hosted runner on the Ubuntu VM pulls the code, rebuilds the four app containers without touching the databases, checks `/health` and runs the smoke test. To switch it on:
   - Install the runner on the VM: GitHub repo → Settings → Actions → Runners → New self-hosted runner → Linux. Then run `sudo ./svc.sh install && sudo ./svc.sh start`.
   - Make sure the code lives at `~/cloudshelf` on the VM.
   - Set the repository variable `DEPLOY_ENABLED` to `true` under Settings → Secrets and variables → Actions → Variables.
   - The variable exists so the pipeline never sits waiting for a runner that is switched off.

## Security summary

| Control | Where |
|---|---|
| Secrets only in `.env` (random, gitignored); every service refuses to start without its secret | `docker-compose.yml`, `scripts/make-env.sh` |
| bcrypt password hashes (10 rounds); same error for unknown email and wrong password | `member-service` |
| JWT (HS256 only, 24 h expiry) checked once at the gateway | `api-gateway/src/auth.js` |
| Client-sent `x-member-*` headers are deleted before routing, so identity can't be forged | `stripIdentityHeaders` |
| Roles: member / librarian / admin; a role sent at registration is ignored | `requireRole`, `validation.js` |
| Ownership: your own basket, loans and holds only; the service checks again (defence in depth) | `requireSelf`, `loan-service/src/http.js` |
| Only the gateway publishes a port; `/internal/*` stock routes are never routed | `docker-compose.yml`, gateway 404 |
| Login and register rate limited (60 per 15 min per IP) | `express-rate-limit` |
| Parameterised SQL everywhere, LIKE wildcards escaped, body size limits | `catalog-service/src/queries.js` |
| Containers run as the non-root `node` user with memory and CPU limits | Dockerfiles, compose |

## Monitoring and logs

- Structured JSON logs (Winston + Morgan) from every service: `docker compose logs -f loan-service`. A copy is kept in a named volume per service: `docker compose exec member-service tail logs/combined.log`.
- Prometheus metrics at `GET /api/admin/metrics` (admin only). They include `cloudshelf_loan_events_total{event="checkout|return|renewal|hold_placed"}` alongside the usual traffic, error and latency metrics.
- `/dashboard` polls the JSON version every 5 seconds.

## Configuration (`.env`)

| Variable | Default | Meaning |
|---|---|---|
| `LOAN_DAYS` | 14 | loan period, and how much a renewal adds |
| `MAX_RENEWALS` | 2 | renewals per loan |
| `MAX_HOLDS` | 3 | open holds per member |
| `HOLD_PICKUP_DAYS` | 3 | how long a returned copy waits for the next member in the queue |
| `JWT_EXPIRES_IN` | 24h | token lifetime |
| `AUTH_RATE_LIMIT` | 60 | login/register attempts per 15 minutes per IP |
| `LOG_LEVEL` | http | `error`, `warn`, `info`, `http` or `debug` |

The loan limit is stored per member (`members.max_active_loans`, default 5), so a librarian could later allow staff accounts more.

## Project structure

```
cloudshelf/
├── docker-compose.yml            whole system as code
├── .env.example                  template (real .env is never committed)
├── database/mysql/init.sql       genres, books, members + sample books
├── services/
│   ├── api-gateway/              src/server.js (route table), auth.js, metrics.js, public/ (web pages)
│   ├── member-service/           src/server.js, validation.js, bootstrap.js (first admin)
│   ├── catalog-service/          src/server.js, queries.js, validation.js (ISBN)
│   └── loan-service/             src/server.js, routes/{basket,loans,holds}.js, rules.js, holds.js
├── scripts/
│   ├── make-env.sh               random secrets into .env
│   ├── smoke-test.sh             84 end-to-end checks
│   └── vm-setup.sh               fresh Ubuntu VM to running app in one go
├── docs/                         design, API, extra feature, VM guide, reflection
└── .github/workflows/ci.yml      unit tests, full-stack test, deploy
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Set MYSQL_ROOT_PASSWORD in .env` | `.env` is missing. Run `./scripts/make-env.sh` next to `docker-compose.yml` |
| `Access denied for user` after editing `.env` | MySQL only reads the password when it creates its volume. Run `docker compose down -v` then `up -d --build` |
| Books list is empty | `init.sql` only runs on an empty volume. Same fix: `down -v` |
| A container is `unhealthy` | `docker compose logs <name>`; the JSON logs say which dependency is down |
| `Too many login attempts` | rate limit hit. Wait 15 minutes, or `docker compose restart api-gateway` in development |
| Windows can't open the site | use the VM's `192.168.56.x` address and check the Host-only adapter is enabled ([docs/VM-SETUP.md](docs/VM-SETUP.md)) |
