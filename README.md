# Trade Rush

Live stock market simulator for a college techfest. The project owner keeps the full spec.

## Stack

How the system is built is described in [architecture.md](architecture.md).

pnpm workspaces + Turborepo monorepo. The stack is locked; ask the project owner before substituting any part of it.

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

### Test database

`pnpm test` writes to the local compose database, never to `DATABASE_URL`. Start it and apply the
migrations first:

```bash
docker compose up -d
local=postgresql://postgres:postgres@localhost:5432/trade_rush
DATABASE_URL=$local DIRECT_URL=$local pnpm --filter @trade-rush/server db:deploy
```

For another local database set `TEST_DATABASE_URL`. A database on another machine is refused unless
`ALLOW_REMOTE_TEST_DATABASE=1` is also set; the load test needs both to measure a remote one.

**Never run `db:migrate` against the Supabase database.** It is for writing new migrations against a
local database, and it can offer to reset the one it is pointed at. Use `db:deploy` there.

## Running the market

Each student registers their own login (60 expected); the app calls each login a team. Every new login
needs a **join code**, which works once, so one person cannot hold several accounts. Make the codes
before the event, a few more than the students you expect, and hand out one printed code each:

```bash
pnpm --silent --filter @trade-rush/server join:codes 80 > codes.txt
```

Run it again for more codes; without a number it only says how many exist and how many are used. Keep
`codes.txt` out of git and off shared screens. Codes are needed in local development too. An unused
code lost by a student can be replaced by a new one, but a used code cannot be used again.

Registration is on the web page and only while the market is closed. Then open it:

```bash
pnpm --filter @trade-rush/server market:open
```

This is one way: registration closes, and no command closes the market again. Late arrivals cannot
register once it is open, so wait until everyone is in. **Opening the market does not start trading:
orders are refused with "Trading opens when the round starts." until Start round.**

For a forgotten PIN:

```bash
pnpm --filter @trade-rush/server team:reset-pin "<team name>" <new 6-digit PIN>
```

### Running the round

The server keeps the event clock. Open the market first, then start the round once, at the start of
Session 1. From then on the clock runs the breaks, unlocks features and announces each step in the
feed. Sessions are labelled only "Session 1", "Session 2" and "Session 3".

| Part | Length | What happens |
| --- | --- | --- |
| Session 1 | 60 min | Trading and news. The market bots are switched on |
| Intermission | 12 min | Market on a break |
| Session 2 | 60 min | Rumours and dividends open |
| Intermission | 12 min | Market on a break |
| Session 3 | 60 min | Loans, short selling and mergers open; margin trading is switched on |
| Closing bell | | The market goes on a break for good |

Each session is three 18 minute blocks with a 3 minute break after the first and the second, so the
clock runs for 3 hours 24 minutes before any pause or extension.

- A locked feature is refused with its own message, for example "Loans are not available until
  Session 3." Plain news, circuit breakers and the bots are never locked.
- Orders are accepted only while the round is running and the market is not on a break. Pausing stops
  the clock and all trading, for teams, bots and forced margin-call sales alike; cancels, loans and
  repayments still work. Resuming starts both again and sets the break to match the current step.
- Skipping moves to the next step and applies it at once, also while paused.
- Extending lengthens the current step, by at most 15 minutes past its scheduled end in all.
- At each of the two breaks in Session 3 the console shows "Interest due". Preview it and charge it
  from the Interest panel. The server never charges interest on its own.
- After the closing bell every order is refused with "The market has closed.", the break cannot be
  ended and teams cannot merge. Cancels, loans, repayments and splits still work.
- The bell saves the **final standings** once. Nothing that happens afterwards changes them. Download
  them as a CSV file from the console. If you go back a step or restart, they are dropped and the next
  bell saves new ones.

The console's **Round** card shows the session, the step, the time left and what comes next, with
**Start round**, **Resume round**, **Skip step**, **Extend step** (whole minutes) and **Close market**.
Skip step needs `SKIP` typed and Close market needs `CLOSE`; the others ask for a confirmation.
Pausing is **Stop trading**, in the bar that stays at the top of the console: one press, no
confirmation. Participants see the step and a countdown in the page header.

**Going back and restarting** (console only):

- **Back one step** (type `BACK`) moves the clock back one step, with its full time. No money or
  share changes. After the closing bell it returns to the step the bell cut short, paused, with the
  market on a break until **Resume round**.
- **Restart session 1, 2 or 3** (type `RESTART`) puts every student's cash, loan, shares, group and
  prices back to how they stood when that session began. Open orders are cancelled, trades made since
  are undone, and the clock waits paused at the session's first block.
- **Restart event** (type `RESTART`) does the same back to the market's opening and sets the clock to
  not started. Logins stay, registration stays closed, and the bots are off until **Start round**.

News, rumours and dividend notices already posted stay in the feed, although money a dividend paid in
the undone time is taken back. Students' screens reload by themselves. Undone trades stay in the
database but the app no longer shows them. A restart is refused while a team it would put back into a
group is suspended. If you go back into an earlier session's trading block, the later session takes a
new starting point when it next begins.

The other controls from a terminal:

```bash
pnpm --filter @trade-rush/server round:start
pnpm --filter @trade-rush/server round:pause
pnpm --filter @trade-rush/server round:resume
pnpm --filter @trade-rush/server round:skip              # type SKIP
pnpm --filter @trade-rush/server round:extend 5          # minutes
pnpm --filter @trade-rush/server round:close             # type CLOSE
pnpm --filter @trade-rush/server round:override loans on # type OVERRIDE; also: off
```

**Override (dry runs only).** `round:override` opens one feature (`rumours`, `dividends`, `loans`,
`shorting` or `mergers`) ahead of its session, until the next session starts. `off` takes back only
an override, never what the session has opened. Loans and short sales also need margin trading on.
It works only on a server started with `ROUND_OVERRIDE_ENABLED=true`; only then does the console show
the override buttons, and only then is `ROUND_TIME_SCALE` honoured (for example `60` runs a minute of
the schedule each second). **`ROUND_OVERRIDE_ENABLED` must be unset before the live event.**

### Organizer accounts

Organizers log in with a name and a passphrase of at least 12 characters, not a team PIN. An
organizer has no cash or shares and cannot trade. Create one on the machine that has the database
settings (`apps/server/.env`):

```bash
pnpm --filter @trade-rush/server organizer:create "<organizer name>"
```

It asks for the passphrase twice and does not show it. Do not use organizer login on a public
address without the login lockout described under "Login lockout" (built in Phase 10).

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
  Once the round has started, rumours and dividends are refused until Session 2.
- A dividend pays the amount per share, in whole paise and no more than the company's last price,
  to every holder, counting shares held in open sell orders. It is refused until trading has
  opened, and shows holders and the total first. It cannot be undone.
- If the connection drops, the tool resends the same request and the server never pays twice. If it
  prints "Unknown. Check the feed before trying again.", look at the feed before running it again:
  a new run is a new request.
- A short seller pays the dividend instead of receiving it. It comes from cash, and any shortfall is
  added to the team's debt.

### Margin, halts, interest and bots

These five tools use the same server address and organizer login as the ones above. Each shows what
it will do and asks before sending.

```bash
pnpm --filter @trade-rush/server margin:set on        # or off
pnpm --filter @trade-rush/server market:halt NEXO 5   # one company, 5 minutes
pnpm --filter @trade-rush/server market:halt all      # every company, until resumed
pnpm --filter @trade-rush/server market:resume all    # or one symbol
pnpm --filter @trade-rush/server bots:set off         # or on
pnpm --filter @trade-rush/server bank:interest
```

- `margin:set` is one switch for loans and short sales, and it starts off. Off refuses new loans and
  short sales; repaying, buying back shorts, margin calls and interest still work. The round switches
  it on when Session 3 begins.
- `market:halt <SYM|all> [minutes]` takes 1 to 180 minutes; without minutes the halt lasts until
  `market:resume`. A halted company refuses new orders and still allows cancels. A manual halt
  replaces any halt already running, and `market:resume` ends automatic halts too.
- `bots:set off` cancels the bots' resting orders and they stop trading. The bots start on, and
  `round:start` switches them on again if they were off.
- `bank:interest` charges 2% of every debt, adding it to the debt and leaving cash alone. It shows
  the number of debtors and the total first, and asks you to type `INTEREST`. Interest is never
  charged automatically; the round only prompts for it.
- The margin and bot switches are kept across a restart.
- If a tool says the change or the interest could not be confirmed, check the market or the debts
  before running it again: a new run is a new request.

### Prices, value and the standings

- **Price band.** A limit order must be within 10% of the recent price: the oldest trade of the last 2
  minutes, or the last price if there is none. A market order stops at the same edge. The refusal names
  the lowest and highest price allowed. A trade at the edge trips the circuit breaker.
- **Last price** is the last trade. The company list, the chart, the order book, the breaker, the price
  band, the bots and the dividend limit use it.
- **Value** is counted at an average price, so one small trade cannot make anyone rich or force a
  margin call. The average is weighted by shares, over the 2 minutes before the company's last trade,
  or 5 minutes once the closing bell has rung. If fewer than 100 shares traded in that time, older
  trades and then the opening price make up the rest. Net value, "Value now", margin ratios, margin
  calls, short limits, group shares and the standings all use it, so "Value now" can differ a little
  from the last price times the shares.
- **Standings.** Every student is ranked by what they own. In a group that is their share of the
  group's value, not the whole group's, so merging lifts nobody. Equal values share a rank. The CSV
  file also gives each group's total, for a separate group prize, and marks suspended teams, which stay
  in the ranking.

| Rule | Value | Constant (all in `packages/shared`) |
| --- | --- | --- |
| Price band | 10% either side of the recent price | `BREAKER_MOVE` |
| Average price window | 2 minutes; 5 minutes after the closing bell | `MARK_WINDOW_MS`, `FINAL_MARK_WINDOW_MS` |
| Fewest shares in the average | 100 | `MARK_MIN_SHARES` |
| Smallest loan | ₹100 | `MIN_LOAN` |

### Margin, breaker and bot rules

Each value is one constant: "shared" is `packages/shared/src/constants.ts`, "server" is
`apps/server/src/config/constants.ts`. Changing one needs a rebuild and redeploy, so do it before the
event.

| Rule | Value | Constant |
| --- | --- | --- |
| Loan limit | ₹1,00,000 of debt per team | `LOAN_LIMIT` (shared) |
| Interest | 2% of the debt per `bank:interest` | `INTEREST_RATE` (shared) |
| Short limit | ₹50,000 of shorts per team across all companies, checked when the order is placed | `SHORT_LIMIT` (shared) |
| Margin call | cash + shares held is below 1.5 x (debt + shorts) | `MAINTENANCE_RATIO` (shared) |
| Call target | liquidate until the ratio is 1.75 | `CALL_TARGET_RATIO` (shared) |
| Margin check | after every trade and every 5 seconds | `MARGIN_CHECK_MS` (server) |
| Circuit breaker | a trade 10% or more from the oldest trade of the last 2 minutes, or from the last price if there is none | `BREAKER_MOVE`, `BREAKER_WINDOW_MS` (server) |
| Automatic halt | 60 seconds | `HALT_MS` (shared) |
| Longest timed manual halt | 180 minutes | `MANUAL_HALT_MAX_MINUTES` (shared) |
| Bot capital | each bot gets (teams / 10) times a team's start in cash and shares | `BOT_TEAMS_PER_START` (server) |
| Bot pace | one decision per bot every 5 seconds | `BOT_TICK_MS` (server) |
| Bot order size | at most 0.5% of its capital, or one share if that is more, and never more than its free cash or shares | `BOT_ORDER_SHARE` (server) |

- A sale of more shares than a team holds is a short sale: held shares are sold first and the excess
  is short.
- A margin call repays debt from cash first, then buys back shorts and sells the largest holdings,
  using ordinary market orders. A halted company waits until it resumes.
- The two market bots, Momentum and Contrarian, trade through the same orders as teams. They cannot
  borrow or sell short, never trade a halted company or a closed market, and have no login. A notice
  in the feed tells participants about them, posted once when they are created. Their rows are
  `market-bot-momentum` and `market-bot-contrarian`. Team names starting with "Market bot", in any
  case, are refused.

### Message limits and one login per team

A student may send at most 5 orders, loan requests and group requests, counted together, in any 2
seconds (`ORDER_RATE_MAX`, `ORDER_RATE_WINDOW_MS` in `packages/shared`), and at most 40 messages of any
kind, cancels included (`MESSAGE_RATE_MAX`), from the web app or a script. A refused request is answered
`{ ok: false, error, code: "rate_limited" }`; wait a moment and send again. Organizers are not limited.
A team has one live connection: logging in again takes over, and the older connection is told
`session:replaced`, closed, and does not reconnect.

### Login lockout

After 5 wrong PINs within a minute, login for that team name answers `429 Too many wrong attempts` for
the rest of the minute; other teams are not affected. The organizer login is counted per address.
Only a wrong PIN counts, not a malformed request or a taken name. The counts are kept in memory and
reset on a restart.

### Breaks, groups and the company cap

Teams may merge into a trading group, but only during a break, and once the round has started only
from Session 3. The round opens and closes its own breaks; the organizer can also do it by hand, with
the same server address and organizer login as the other tools.

```bash
pnpm --filter @trade-rush/server break:start
pnpm --filter @trade-rush/server break:end
pnpm --filter @trade-rush/server team:split "Team name"
```

- A break refuses every new order: teams, bots and forced margin-call sales. Cancels, loans,
  repayments, interest and dividends still work. A manual halt stays in force after `break:end`.
  A break is kept across a restart.
- A captain invites another team by its name; the other team's captain accepts or declines.
  The inviting captain leads the group. A group has at most 5 teams (`GROUP_MAX_MEMBERS`).
- A team in a margin call, or with a net value of zero or less, cannot join. Open orders of both
  sides are cancelled when the merge happens.
- A group is a new ledger holding the cash, debt and shares of its members. Every member trades,
  cancels, borrows and repays with it, and any member may cancel any of the group's open orders. Each
  member keeps their own message limits. Only the captain invites, accepts and splits. The loan and
  short limits grow with the number of members.
- A split, by the captain or `team:split`, runs only during a break and dissolves the whole group.
  Each team gets back its share of the group's net value, in proportion to what it brought. Cash is
  rounded down to the paisa and shares to whole shares; the remainder goes to the largest contributor,
  so nothing is created or lost. Every member gets the group's average cost.
- No team or group may hold more than 25% of a company's float, counting its open buy orders
  (`FLOAT_CAP`), and never less than 40 shares (`FLOAT_CAP_MIN`) so small dry runs can still trade.
  Only new buys are refused; a ledger above the cap may still sell. Bots follow the same rule.
- Invitations are kept in memory and vanish on a restart. Groups are rebuilt from the saved merge
  and split events at start.

### The organizer console

Open the web app, press **Register or log in**, then **Organizer login**, and sign in with the organizer name and passphrase. The
console is one page for one operator:

- **Bar at the top**, on screen however far you scroll: market open or not, how many changes are waiting to be saved ("All saved" when none), and **Stop trading** (see "Kill switch"). A crash loses whatever is waiting, so do not restart the server until it says "All saved".
- **Round:** the event clock and its controls, in an "Event controls" block (see "Running the round"). Besides Skip step and Close market it has **End session** (type `END`: jump to the next intermission, or close the event after session 3).
- **Final standings**, once the closing bell has rung: download them as a CSV file.
- **Market:** open the market (type `OPEN`; it closes registration and cannot be undone), **pause or
  resume registration** while the market is still closed (a paused registration refuses new teams with
  "Registration is paused. Ask an organizer."; teams already registered are not affected; once the
  market is open it cannot be reopened), start and end
  a break, turn margin trading and the market bots on or off, halt or resume one company or all.
- **Feed:** post news, a rumour or a dividend. A dividend shows who would be paid first, then needs the
  company's symbol typed, as `dividend:pay` does in the terminal.
- **Teams:** every team ranked by net value with cash, loan, margin ratio, group and margin-call state. A team in a group is shown with its own share of the group's money. **Suspend** (type `SUSPEND`) cancels a team's open orders, closes its connection and blocks its login and orders, until **Reinstate**. Holdings and history stay. A team in a group must be split first, a suspended team cannot join one, and the bots cannot be suspended.
- **Bots page:** the **Bots** button next to the page title opens a read-only view of the two market bots: on or off, net value, cash, shares, open orders, orders placed, failed ticks and the last order. It uses the same organizer login.
- **Groups:** split a group during a break. **Interest:** preview, then type `INTEREST` to charge it.

Every button sends the same server event as its terminal command, so there is one record of what was
done. The terminal commands still work and are the backup if the page is not available. The console
shows the last state the server sent, marked "Not live", if the connection drops, and a change whose
answer was lost says so instead of repeating itself.

### Working on the project

See `PROJECT-STATUS.md` for where things stand, `DEVELOPMENT-PLAN.md` for what is next and
`QUALITY-AUDIT.md` for the quality checklist. A workflow runs the checks below on every pull request.
Rules for everyone:

- One branch per piece of work, one git worktree per person or agent. Never switch branches in a
  folder someone else is working in.
- Run `pnpm typecheck --force`, `pnpm lint`, `pnpm build` and `pnpm test` before a pull request.
- Update this file, `PROJECT-STATUS.md`, `DEVELOPMENT-PLAN.md` and `CHANGELOG.md` in the same change
  as the code they describe.
- Never mention the coding tool in commits, code or docs.
- Nothing merges into `main` without the owner's explicit confirmation.

### Kill switch

To stop the market at once, press **Stop trading** in the bar at the top of the console. One press
stops the clock and every order, bots included ("Trading is paused by the organizers."). Cancels, loans
and repayments still work, and nothing is lost. The stop outlasts a server restart. To go on, press
**Resume round** and confirm. Terminal backup: `pnpm --filter @trade-rush/server round:pause`, then
`round:resume`. Never deploy code mid-event; pausing is the rollback.

### Backup and restore

`scripts/db-backup.sh` saves the whole database to `backups/trade-rush-<time>.dump` (needs
`pg_dump`; read-only against the database; the folder is not committed) and checks the file reads back.
Take one just before the event and another after the last session. To prove a backup restores, create
an empty scratch Postgres and run `scripts/db-restore-check.sh <dump> <scratch-url>`: it restores and
compares every table's row count with the live database. It refuses a scratch URL that is the live
database or is not empty. Supabase's own daily backups are a second copy, not a substitute.

### Before the event

- Confirm the `Stock` table holds exactly six rows. Every registration grants shares of every row.
- The bots are created once, the first time the server sees the market open, and their capital is
  sized from the number of teams registered then. With no teams they are not created. A restart
  keeps them as they are and never creates them again. If creating them fails, the server logs it
  and tries again every 5 seconds.
- Make and print the join codes, and check that `join:codes` reports none used.
- Halts are memory only: a restart lifts them. The round comes back paused, so nothing trades until
  you resume it. Halt a company again first if it must stay halted.
- Unset `ROUND_OVERRIDE_ENABLED` and `ROUND_TIME_SCALE` on the server, restart it, and check that the
  console shows no override buttons.
- After a restart the round comes back paused. Check the Round card and press **Resume round**.
- Logins last 12 hours, longer than the event, so nobody is signed out mid-session.
- Run the server in the same region as the database. Orders are confirmed at once and saved just
  after, in order. No order is refused for waiting.
- Stop the server normally (Ctrl-C, or the host's stop, which sends SIGTERM), never `kill -9`. It
  takes no more orders and saves what is still waiting first, for up to 20 seconds. The host must
  wait at least **25 seconds** between its stop signal and a forced kill: on Render set the
  maximum shutdown delay to 60, on Fly set `kill_timeout = 25` (or more), on Railway set
  `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=25` (or more).
- The bots need an always-on server: a sleeping free instance stops margin calls and bots.
- Run **exactly one** server instance. A server takes a database lock as it starts and holds it
  until it exits; a second one waits, logging "Another server holds the database", until the first
  has stopped. The new server opens its port first and answers `/health` with `{"status":"starting"}`
  (and 503 to everything else) until it holds the lock, so a host that stops the old server only
  once the new port is open (Render) can deploy over a running one. Deploys still must not overlap
  in work: never deploy during the event. If a server finds another one has taken the lock from it,
  it exits at once.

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
| server | `ROUND_OVERRIDE_ENABLED` | `true` or `false`, default `false`. Allows `round:override` and a faster clock, for dry runs. Must be unset for the live event |
| server | `ROUND_TIME_SCALE` | Schedule seconds per real second, default `1`. Ignored unless `ROUND_OVERRIDE_ENABLED=true` |
| web | `VITE_SERVER_URL` | Server origin the client connects to |

Each app's `.env.example` is the source of truth; copy it to `.env` and fill in real values. `.env*` is gitignored except the examples.

Margin, halts and bots add no environment variables: the switches are set by the organizer tools and
the values are the constants listed above.

## Deployment

Three parts: the web app on **Vercel**, the server on **Render**, the database on **Supabase**.
The server cannot run on Vercel: it holds the market in memory and keeps live connections open.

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
- **Redeploys.** The new server opens its port at once and answers `/health` with "starting" while it
  waits for the old one to stop, so Render stops the old one and the deploy finishes. The market is
  down for the few seconds between the two. Not checked on Render yet: try it on the dry run.
- **Stop delay.** The old server needs up to 20 seconds to save its last orders, so the host must
  not kill it sooner than 25.

### Web on Vercel

Set `VITE_SERVER_URL` to the Render address (a Config variable: it is public by design), then
**redeploy**. Vite bakes the value in at build time, so changing it alone does nothing.

### Database on Supabase

Managed Postgres with Prisma. The migrations and `db:seed` run against it with `db:deploy` and
`db:seed` from your machine, never from the host.
