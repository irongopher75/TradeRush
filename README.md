# Trade Rush

Live stock market simulator for a college techfest. See `CLAUDE.md` for the full spec.

## Stack

pnpm workspaces + Turborepo monorepo. See `CLAUDE.md` section 1 for the locked stack.

## Local setup

```bash
pnpm install
cp apps/server/.env.example apps/server/.env
cp apps/web/.env.example apps/web/.env
docker compose up -d        # local Postgres, or point DATABASE_URL at Supabase instead
pnpm --filter @trade-rush/server db:deploy     # apply the migrations
pnpm --filter @trade-rush/server db:seed       # list the six companies, once
pnpm dev
```

- Server: http://localhost:4000 (health check at `/health`)
- Web: http://localhost:5173

**Never run `db:migrate` against the Supabase database.** It is for writing new migrations against a
local database, and it can offer to reset the one it is pointed at. Use `db:deploy` there.

## Running the market

Teams register on the web page while the market is closed. Then open it:

```bash
pnpm --filter @trade-rush/server market:open
```

This is one way: trading starts, registration closes, and no command closes the market again. Late
arrivals cannot register once it is open, so wait until everyone is in.

For a forgotten PIN:

```bash
pnpm --filter @trade-rush/server team:reset-pin "<team name>" <new 6-digit PIN>
```

### Before the event

- Confirm the `Stock` table holds exactly six rows. Every registration grants shares of every row.
- Logins last 4 hours. Anyone who registered earlier than that has to log in again.
- Run the server in the same region as the database. Orders are confirmed at once and saved just
  after, in order. No order is refused for waiting.
- Stop the server normally (Ctrl-C, or the host's stop, which sends SIGTERM), never `kill -9`. It
  takes no more orders and saves what is still waiting first, for up to 20 seconds. The host must
  wait at least **25 seconds** between its stop signal and a forced kill: on Fly set
  `kill_timeout = 25` (or more), on Railway set `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=25` (or more).
- Run **exactly one** server instance. A server takes a database lock as it starts and holds it
  until it exits; a second one waits, logging "Another server holds the database", until the first
  has stopped. So deploys must not overlap (Railway: overlap 0 seconds; Fly: one machine, no
  bluegreen), and no health check may require the new server to answer before the old one stops,
  or the deploy will wait on itself. If a server finds another one has taken the lock from it, it
  exits at once.

To retry a dry run, on a **test database only**, delete the `MarketState` row
(`DELETE FROM "MarketState";`) and restart the server. The market is then closed and registration
open. Teams, holdings and trades are kept.

## Environment variables

| App | Var | Purpose |
| --- | --- | --- |
| server | `NODE_ENV` | `development` / `production` |
| server | `PORT` | HTTP + Socket.IO port, default 4000 |
| server | `CORS_ORIGIN` | Allowed origin for the web app |
| server | `DATABASE_URL` | Postgres connection string (used from Phase 3) |
| server | `DIRECT_URL` | Direct connection Prisma migrations use; same value as `DATABASE_URL` |
| server | `JWT_SECRET` | Signs login tokens. Required; production refuses the example value |
| web | `VITE_SERVER_URL` | Server origin the client connects to |

Each app's `.env.example` is the source of truth; copy it to `.env` and fill in real values. `.env*` is gitignored except the examples.

## Deployment target

**Railway** — single Node process (Express + Socket.IO), chosen over Fly.io for simpler dashboard-based env var management, which suits a single-run event with no dedicated ops time.

**Database: Supabase** — managed Postgres, used via its direct connection string with Prisma (not Railway's own Postgres add-on). The server is one long-lived Node process, not serverless, so the direct connection (port 5432) is used rather than Supabase's pgbouncer pooler (port 6543).
