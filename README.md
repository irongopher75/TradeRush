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

### Organizer accounts

Organizers log in with a name and a passphrase of at least 12 characters, not a team PIN. An
organizer has no cash or shares and cannot trade. Create one on the machine that has the database
settings (`apps/server/.env`):

```bash
pnpm --filter @trade-rush/server organizer:create "<organizer name>"
```

It asks for the passphrase twice and does not show it. Do not use organizer login on a public
address until login rate limiting exists (Phase 10).

### News, rumours and dividends

Organizers post to every participant's screen from a terminal. Participants can only read. Each
command logs in, shows exactly what it will send, and asks before sending:

```bash
pnpm --filter @trade-rush/server news:post "<headline>" [--company SYM] [--body "<text>"]
pnpm --filter @trade-rush/server rumour:post "<headline>" [--company SYM] [--body "<text>"]
pnpm --filter @trade-rush/server dividend:pay <SYM> <amount per share>
```

- The server address is `SERVER_URL` (default `http://localhost:4000`). Set `ORGANIZER_NAME` and
  `ORGANIZER_PASSPHRASE` to skip the prompts. Never put the passphrase in a shared shell history.
- Headlines run to 140 characters and bodies to 500, as plain text. News and rumours work at any
  time, even before the market opens. Rumours are shown as unconfirmed and never move a price.
- A dividend pays the amount per share, in whole paise and no more than the company's last price,
  to every holder, counting shares held in open sell orders. It is refused until trading has
  opened, and shows holders and the total first. It cannot be undone.
- If the connection drops, the tool resends the same request and the server never pays twice. If it
  prints "Unknown. Check the feed before trying again.", look at the feed before running it again:
  a new run is a new request.

### Before the event

- Confirm the `Stock` table holds exactly six rows. Every registration grants shares of every row.
- Logins last 4 hours. Anyone who registered earlier than that has to log in again.
- Run the server in the same region as the database. Orders are confirmed at once and saved just
  after, in order. No order is refused for waiting.
- Stop the server normally (Ctrl-C, or the host's stop, which sends SIGTERM), never `kill -9`. It
  takes no more orders and saves what is still waiting first, for up to 20 seconds. The host must
  wait at least **25 seconds** between its stop signal and a forced kill: on Render set the
  maximum shutdown delay to 60, on Fly set `kill_timeout = 25` (or more), on Railway set
  `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=25` (or more).
- Run **exactly one** server instance. A server takes a database lock as it starts and holds it
  until it exits; a second one waits, logging "Another server holds the database", until the first
  has stopped. So deploys must not overlap (Render: no health check path; Railway: overlap 0 seconds; Fly: one
  machine, no bluegreen), and no health check may require the new server to answer before the old one stops,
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
| server | `DIRECT_URL` | Connection Prisma migrations use; same value as `DATABASE_URL` (Session pooler on Render) |
| server | `JWT_SECRET` | Signs login tokens. Required; production refuses the example value |
| web | `VITE_SERVER_URL` | Server origin the client connects to |

Each app's `.env.example` is the source of truth; copy it to `.env` and fill in real values. `.env*` is gitignored except the examples.

## Deployment

Three parts: the web app on **Vercel**, the server on **Render**, the database on **Supabase**.
`CLAUDE.md` section 1 explains why the server cannot run on Vercel: it holds the market in memory
and keeps live connections open.

### Server on Render

Create a **Web Service** from this repository, branch `main`, root directory empty.

| Setting | Value |
| --- | --- |
| Build command | `npm install -g pnpm@12.26.0 && NODE_ENV=development pnpm install --frozen-lockfile && pnpm --filter @trade-rush/server db:generate` |
| Start command | `pnpm --filter @trade-rush/server start` |
| Region | The same region as the Supabase project |
| Health check path | Leave empty (see below) |
| Auto-Deploy | Off: no automatic deploys during an event |
| Maximum shutdown delay | 60 seconds (at least 25) |

Environment variables: `NODE_VERSION=22`, `NODE_ENV=production`, `JWT_SECRET` (a long random value,
for example `openssl rand -hex 32`), `CORS_ORIGIN` (the Vercel address, no trailing slash),
`DATABASE_URL` and `DIRECT_URL`. Do not set `PORT`: Render sets it.

**Database string.** Render cannot reach Supabase's *Direct connection* (IPv6 only). Use the
**Session pooler** string from Supabase's Connect panel (user `postgres.<project ref>`, port 5432)
for both `DATABASE_URL` and `DIRECT_URL`. Never the Transaction pooler: it breaks migrations and
the server's database lock.

Check it at `https://<service>.onrender.com/health`.

- **Free plan is for testing only.** It sleeps after about 15 minutes idle, which drops every live
  connection, and orders still waiting to be saved at that moment can be lost. Use a paid always-on
  instance for the dry run and the event.
- **Deploys must not overlap.** The server waits for the old one to stop before it listens. A health
  check path makes Render start the new server first, so the deploy would wait on itself. Test a
  redeploy before the event.
- **Stop delay.** The old server needs up to 20 seconds to save its last orders, so the host must
  not kill it sooner than 25.

### Web on Vercel

Set `VITE_SERVER_URL` to the Render address (a Config variable: it is public by design), then
**redeploy**. Vite bakes the value in at build time, so changing it alone does nothing.

### Database on Supabase

Managed Postgres with Prisma. The migrations and `db:seed` run against it with `db:deploy` and
`db:seed` from your machine, never from the host.
