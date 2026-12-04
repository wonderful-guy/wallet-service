# wallet-service

[![CI](https://github.com/wonderful-guy/wallet-service/actions/workflows/ci.yml/badge.svg)](https://github.com/wonderful-guy/wallet-service/actions/workflows/ci.yml)

A multi-currency wallet backend on a double-entry Postgres ledger, with a small React UI and an OpenAPI spec.

![Wallet screen with balances, top-up form and a statement with running balance](docs/wallet.png)

Most wallet prototypes keep a `balance` column and run `UPDATE ... SET balance = balance - $1`. That breaks as soon as a request is retried, two payments race, or someone asks why a balance is what it is. Here every money movement is a balanced ledger transaction, and the rules that keep money safe live inside Postgres, so a bug in the API or a hand-written SQL statement cannot overdraw a wallet or unbalance the books.

## What it does

- Users with a wallet per currency (USD and EUR). Each wallet is three ledger accounts: available, on hold and pending withdrawals.
- Card top-ups through a funding provider interface. Demo mode simulates cards (including declines). A Stripe adapter creates confirmed PaymentIntents when `STRIPE_SECRET_KEY` is set.
- Peer-to-peer transfers by user id or handle.
- Holds that work like card authorizations: authorize, capture once (full or partial, the rest is released), release, or auto-expire.
- Withdrawals to a bank: `requested -> approved -> paid`, or `rejected` from either state. Funds are held while pending and returned on reject.
- Daily and per-transaction limits per user, currency and operation, with per-user overrides.
- `Idempotency-Key` required on every POST: stored responses are replayed, a duplicate in flight gets 409, a reused key with a different body gets 422.
- Statement with running balance, and an admin page with the trial balance, withdrawal review queue and the journal.

## Quick start

```sh
git clone https://github.com/wonderful-guy/wallet-service.git
cd wallet-service
./scripts/setup.sh        # Windows: powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
npm start
```

Open http://localhost:3000 and pick a demo user. API docs are at http://localhost:3000/docs.

Already have Postgres 14 or newer? Skip Docker:

```sh
DATABASE_URL=postgres://user:pass@localhost:5432/wallet npm start
```

`npm start` runs migrations and seeds demo data into an empty database by itself, so `setup.sh` is only needed to start the bundled database.

## Run it on macOS

Prerequisites:

- Node 22.13 or newer. With [nvm](https://github.com/nvm-sh/nvm): `nvm install 22 && nvm use` (the repo has an `.nvmrc`).
- Docker Desktop, running. Or an existing Postgres, see `DATABASE_URL` below.

```sh
npm install
./scripts/setup.sh
npm start
```

`setup.sh` starts Postgres 16 in Docker on port 5433 (so it does not clash with a local Postgres on 5432), waits until it is healthy, runs migrations and seeds demo users. You should see:

```
Postgres is up at postgres://wallet:***@localhost:5433/wallet
Applied migrations: 001_ledger.sql, 002_wallet.sql
Seeded demo users: alice, ben, carla, dev

Database ready. Start the app with: npm start
```

and then from `npm start`:

```
wallet-service listening on http://localhost:3000
  UI:       http://localhost:3000/
  API docs: http://localhost:3000/docs
  Funding:  demo (simulated cards)
```

## Run it on Windows

Prerequisites:

- Node 22.13 or newer: `winget install OpenJS.NodeJS.LTS`, or [nvm-windows](https://github.com/coreybutler/nvm-windows) then `nvm install 22` and `nvm use 22`.
- Docker Desktop, running (WSL 2 backend). Or an existing Postgres.

In PowerShell:

```powershell
npm install
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
npm start
```

To use an existing database instead of Docker:

```powershell
$env:DATABASE_URL = "postgres://user:pass@localhost:5432/wallet"
npm start
```

You should see the same output as on macOS. Open http://localhost:3000.

## Run it on Linux

Prerequisites:

- Node 22.13 or newer: `nvm install 22`, or NodeSource (`curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs`).
- Docker Engine with the compose plugin (`sudo apt-get install docker.io docker-compose-v2` on Ubuntu, then add yourself to the `docker` group). Or an existing Postgres.

```sh
npm install
./scripts/setup.sh
npm start
```

If Postgres is not reachable, `npm start` stops with a clear message instead of a stack trace:

```
  Cannot reach Postgres at postgres://wallet:***@localhost:5433/wallet
  (connect ECONNREFUSED ::1:5433; connect ECONNREFUSED 127.0.0.1:5433)

  Start the bundled database first:
    macOS / Linux:  ./scripts/setup.sh
    Windows:        powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
```

## Configuration

All settings are optional. Put them in the environment or in a `.env` file (see `.env.example`).

| Variable | Default | What it does |
| --- | --- | --- |
| `DATABASE_URL` | `postgres://wallet:wallet@localhost:5433/wallet` | Postgres connection. The default matches `docker-compose.yml`. |
| `PORT` | `3000` | HTTP port. |
| `HOST` | `localhost` | `localhost` listens on 127.0.0.1 and ::1 only. Use `0.0.0.0` in a container. |
| `FUNDING_PROVIDER` | `demo`, or `stripe` if a key is set | Where top-up money comes from. |
| `STRIPE_SECRET_KEY` | unset | Stripe secret key. Use a test key (`sk_test_...`). |
| `HOLD_DEFAULT_TTL_SECONDS` | `604800` (7 days) | Hold expiry when the request does not set one. |
| `SWEEP_INTERVAL_MS` | `15000` | How often expired holds are released and old idempotency keys purged. `0` turns it off. |
| `IDEMPOTENCY_RETENTION_HOURS` | `24` | How long stored responses are kept. |
| `SEED_DEMO_DATA` | `true` | Seed demo users into an empty database on start. |

Demo test cards for `payment_method`: `pm_demo_visa` (default, approves), `pm_demo_declined`, `pm_demo_insufficient_funds`, `pm_demo_expired`. With Stripe in test mode, use Stripe's test PaymentMethods such as `pm_card_visa` or `pm_card_chargeDeclined`.

## How it works

```
React UI (src/web)  --->  node:http server (src/server/http)
                              |  X-User-Id (demo auth), Idempotency-Key
                              v
                          idempotency.ts   claim key -> run -> store response in the same transaction
                              v
                          services/*        transfers, holds, withdrawals, topups, limits
                              v
                          ledger.ts         lock accounts in id order, post balanced entries
                              v
                          Postgres          triggers: balance check at COMMIT, cached balances,
                                            no negative balance, append-only entries
```

Money flows through these accounts (per currency):

| Operation | Debit | Credit |
| --- | --- | --- |
| Top-up | settlement cash (asset) | user wallet |
| Transfer | sender wallet | recipient wallet |
| Authorize hold | user wallet | user holds |
| Capture hold | user holds (full amount) | merchant payable (captured), user wallet (remainder) |
| Release or expire hold | user holds | user wallet |
| Request withdrawal | user wallet | user pending withdrawals |
| Pay withdrawal | user pending withdrawals | settlement cash |
| Reject withdrawal | user pending withdrawals | user wallet |

Main files:

- `sql/001_ledger.sql`: accounts, transactions, entries and the triggers that guard them.
- `sql/002_wallet.sql`: top-ups, transfers, holds, withdrawals, limits, idempotency keys.
- `src/server/ledger.ts`: posting transactions and locking accounts in a consistent order.
- `src/server/idempotency.ts`: the Idempotency-Key protocol.
- `src/server/services/`: one file per feature.
- `src/server/funding/`: the provider interface, the demo provider and the Stripe adapter.
- `src/server/openapi.json`: the API spec served at `/openapi.json` and rendered at `/docs` by a small viewer with a "Try it" panel (no CDN).
- `src/web/`: the React + Vite UI.

## API

Amounts are integers in minor units (`1050` is 10.50). User routes need `X-User-Id` (a seeded user id from `GET /v1/users`). Every POST needs `Idempotency-Key`. Full schemas at `/docs`.

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/health` | Database reachable, funding provider in use |
| GET | `/v1/users` | Demo users |
| GET | `/v1/me` | Current user and balances |
| GET | `/v1/balances` | Available, on hold, pending withdrawals, total per currency |
| GET | `/v1/wallets/{currency}/statement` | Statement with running balance, `?limit=&before=` |
| GET | `/v1/limits` | Limits and today's usage (UTC) |
| POST | `/v1/topups` | Charge a card and credit the wallet |
| GET | `/v1/topups` | List top-ups |
| POST | `/v1/transfers` | Send money to a user id or handle |
| GET | `/v1/transfers` | List transfers |
| POST | `/v1/holds` | Authorize a hold |
| GET | `/v1/holds` | List holds |
| POST | `/v1/holds/{id}/capture` | Capture fully or partly, release the rest |
| POST | `/v1/holds/{id}/release` | Release a hold |
| POST | `/v1/withdrawals` | Request a withdrawal |
| GET | `/v1/withdrawals` | List my withdrawals |
| GET | `/v1/admin/trial-balance` | Trial balance from ledger entries |
| GET | `/v1/admin/transactions` | Latest ledger transactions with entries |
| GET | `/v1/admin/withdrawals` | Withdrawals, `?status=` |
| POST | `/v1/admin/withdrawals/{id}/approve` | `requested -> approved` |
| POST | `/v1/admin/withdrawals/{id}/pay` | `approved -> paid` |
| POST | `/v1/admin/withdrawals/{id}/reject` | `-> rejected`, body `{ "reason": "..." }` |
| POST | `/v1/admin/holds/expire` | Release overdue holds now |
| PUT | `/v1/admin/users/{id}/limits` | Set a per-user limit |

Example:

```sh
ALICE=$(curl -s localhost:3000/v1/users | node -pe 'JSON.parse(require("fs").readFileSync(0)).data[0].id')

curl -s -X POST localhost:3000/v1/transfers \
  -H "X-User-Id: $ALICE" -H "Idempotency-Key: dinner-2026-12-03" \
  -H "Content-Type: application/json" \
  -d '{"to":"ben","currency":"USD","amount":2500,"note":"Dinner"}'
```

Send the same request again and you get the same body back with `Idempotent-Replayed: true`, and no second transfer.

Errors look like `{"error":{"code":"insufficient_funds","message":"...","details":{...}}}`. Codes you will see: `invalid_request`, `idempotency_key_required`, `unauthenticated`, `not_found`, `request_in_progress` (409), `hold_not_authorized` (409), `hold_expired` (409), `invalid_transition` (409), `idempotency_key_reused` (422), `insufficient_funds` (422), `limit_exceeded` (422), `card_declined` (402), `funding_provider_error` (502).

![Admin screen with withdrawal queue, journal and trial balance](docs/admin.png)

## Tests

```sh
npm test            # everything, needs Postgres
npm run test:unit   # no database needed
npm run typecheck
```

Database tests read `DATABASE_URL` (default `postgres://localhost:5432/postgres`), create a database with a random name per test file, and drop it afterwards, so they can run next to other projects on the same server. Without a reachable database they are skipped with a message. CI sets `REQUIRE_DB=1` so a missing database fails the run instead.

What is covered: every database guarantee (unbalanced commit, overdraft by raw SQL, append-only entries, currency mismatch), every service, the HTTP API including all idempotency cases, and concurrency: 20 parallel transfers from one wallet with room for 10 (exactly 10 succeed, the balance ends at zero and never goes negative), 20 crossing transfers between two users (no deadlocks), 10 parallel requests with one Idempotency-Key (one transfer), and racing captures, releases and sweepers on the same holds (the books still balance).

## Deploying

- **Docker**: build with `npm ci && npm run build`, then run `node dist/server/main.js` in a `node:22-slim` image with `HOST=0.0.0.0` and `DATABASE_URL` pointing at a managed Postgres. Copy `dist/` and `sql/` (migrations are read at startup) plus `node_modules` from `npm ci --omit=dev`.
- **Render, Fly or Railway**: add a managed Postgres, set `DATABASE_URL` and `HOST=0.0.0.0`, build command `npm ci && npm run build`, start command `node dist/server/main.js`.
- **A VPS with systemd**: run `node dist/server/main.js` as a service with `Restart=always` and an `EnvironmentFile`, behind nginx or Caddy for TLS.

Add real authentication before putting it on the internet (see Limitations).

## Design notes

- **Integers in minor units everywhere.** `bigint` in Postgres, safe integers in JS, capped at 10 million per request so sums stay exact. The `pg` int8 parser refuses values that would lose precision instead of rounding them.
- **The database enforces the money rules.** A deferred constraint trigger checks debits equal credits at COMMIT, a trigger keeps cached balances and fails the statement if a user account would go negative, and entries cannot be updated, deleted or truncated. The service code checks the same things first to return friendly errors, but it is not the last line of defense.
- **Row locks in a fixed order.** Every operation locks the affected user accounts with `SELECT ... FOR UPDATE ORDER BY id` before touching money, so crossing transfers cannot deadlock. Limit checks run under the same lock, so parallel requests cannot both slip under a daily limit. I chose pessimistic locks over `SERIALIZABLE` retries because wallet contention is per user and short, and the behavior is easier to reason about.
- **System accounts do not cache a balance.** Settlement cash and merchant payable would otherwise be a hot row that every top-up in the system locks. Their balances come from entries in the trial balance, which also checks every cached user balance against its entries.
- **Idempotent responses are stored in the same transaction as the money movement.** If the process dies before COMMIT, neither exists and a retry runs cleanly. A claim that is never finished expires after 60 seconds and the next retry takes over. The top-up passes the client's key through to the card provider, so a retry after a timeout cannot charge twice.
- **Holds settle like card authorizations.** One capture per hold, the remainder released in the same ledger transaction. An overdue hold that has not been swept yet is expired on the spot when someone tries to capture it, and the sweeper uses `SKIP LOCKED` so several instances can run at once.

## Limitations

- No real authentication. `X-User-Id` stands in for a session, and admin routes are open. Put real auth (sessions or JWT) and role checks in front before any real use.
- Demo funding is simulated. The Stripe adapter does not handle 3-D Secure (`requires_action` is treated as a failed top-up), and there are no webhooks, refunds or disputes.
- Withdrawals are a state machine for an operator. Nothing is sent to a bank; "paid" means an admin marked it paid.
- No currency exchange. USD and EUR are separate wallets.
- Limits use the UTC day, not the user's local day.
- The `pg` pool and Node process are single instance by default. Several instances work (all locking is in Postgres), but there is no metrics or tracing setup.

## Author

Built by Roman Baranov. [LinkedIn](https://www.linkedin.com/in/deserwantus) · [Portfolio](https://wonderful-guy.github.io) · [GitHub](https://github.com/wonderful-guy)

## License

MIT © Roman Baranov
