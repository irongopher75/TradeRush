# Changelog

## Phase 0 — Foundations

Monorepo scaffold (pnpm + Turborepo), shared tsconfig, ESLint/Prettier, `packages/shared` with
empty types, minimal Express + Socket.IO server, minimal Vite + React web app, socket echo
round-trip between them. Deployment target: Railway.

## Phase 1 — Order-matching engine

Pure, unit-tested matching engine with price-time priority, self-trade prevention and order
validation. Database moved to Supabase Postgres.

## Phase 2 — Entities and the ledger

Entity model (cash, holdings, debt) with all-or-nothing trade settlement, plus buying-power and
holdings checks. No margin or shorting yet.

## Phase 3 — Realtime and persistence

Prisma schema, repositories, Socket.IO rooms and resync on reconnect. Audit fixes: submits and
cancels run one at a time, resting orders reserve cash and shares, only the owner can cancel,
payloads are validated, and prices are whole paise. Socket identity is not yet authenticated.

## Phase 4 — Core participant frontend

Self-service registration and login with signed tokens, one trading screen for laptop and phone
(market and limit orders with a confirm step, cancelling, live offers and portfolio), the design
tokens and shared controls, and a one-way market opening switch. No order is refused for waiting:
each is confirmed from memory at once and saved just after, in order, in one database statement,
by a write queue that retries until it succeeds. Stop the server normally (never `kill -9`) so
pending writes are saved.
A limit order that would cross its sender's own resting order is refused, and the ticket says so before review.
While an order is still being saved after 0.4s, its stock shows a "Saving" countdown in My shares
and Open orders, and further orders and cancels on it wait; the server itself never holds them.

## Phase 5 — Rumours, dividends, news

Organizer accounts (name and passphrase, no cash, cannot trade) and a feed of news, rumours and
dividends. An organizer posts from a terminal; the item reaches every connected screen at once,
then is saved in the background like an order. Late and reconnecting screens get the latest 50
items, and request ids survive a restart so a retried dividend is never paid twice. A rumour never
touches a price or an order book. A dividend credits holders exactly, in whole paise, once trading
has opened. The trading screen gets a news strip at every width and a News card; participants can
only read.

## Phase 6 — Margin, shorting, circuit breakers, market bots

Loans up to a fixed limit and short selling within a fixed allowance, behind one organizer switch.
A team below the maintenance ratio is liquidated through ordinary orders and told what was sold. A
company that moves 10% within 2 minutes halts for 60 seconds, and an organizer can halt or resume
one or all. Two disclosed bots, Momentum and Contrarian, trade through the same order path as teams.
New organizer commands: `margin:set`, `market:halt`, `market:resume`, `bots:set` and
`bank:interest`; interest is not automatic until Phase 9. Halts are held in memory only, so a
restart resumes trading.

## Phase 7 — Mergers and demerges

Teams can merge into a trading group of up to 5 during a market break, led by the inviting captain,
and split again at a break in proportion to the value each brought. A break is opened and closed by
the organizer (`break:start`, `break:end`) and refuses every new order. Only the captain trades for
a group. No team or group may hold more than 25% of a company's float (never fewer than 40 shares).
New organizer commands: `break:start`, `break:end`, `team:split`. Invitations are held in memory
only, so a restart drops them.

## Phase 8 — Organizer console

One web page for the organizer: open the market, breaks, margin and bot switches, halts, news,
rumours, dividends, interest, a live table of every team and group split, behind an organizer login on
the login screen. It uses the same server events as the terminal commands, plus a new `admin:open`.
Participants get a price chart with an off-by-default 10 and 20 minute average and volume toggle. The
server now keeps the last 300 trades per company (was 50), so the chart keeps its history after a
reconnect. There is no big screen yet.

## Phase 9 — Round orchestration

The server now keeps the event clock: three sessions of 60 minutes (18 minute blocks with 3 minute
breaks), 12 minute intermissions and a closing bell that leaves the market closed. Session 2 opens
rumours and dividends; Session 3 opens loans, short selling and mergers and switches margin trading
on, with an interest prompt at its breaks. A Round card in the organizer console and the commands
`round:start`, `round:pause`, `round:resume`, `round:skip`, `round:extend`, `round:close` and
`round:override` control it; participants see a countdown and why a feature is locked. The round
comes back paused after a restart. New server variables `ROUND_OVERRIDE_ENABLED` (default false, unset
for the live event) and `ROUND_TIME_SCALE` (dry runs only).

## Mergers removed, then restored

Merging and splitting teams was removed, then put back at the owner's request. The code is as it was
after Phase 7, with the Phase 10 changes below on top.

## Phase 10 — Hardening (merged 2026-12-18)

Orders are limited per team: at most 5 `order:submit` in any 2 seconds (`ORDER_RATE_MAX`,
`ORDER_RATE_WINDOW_MS`), for the web app and scripts alike. A refused order answers
`{ ok: false, error, code: "rate_limited" }`. A team may have only one live connection: a new login
takes over, and the old connection receives `session:replaced` and is closed. The web app then returns
to the login screen.

Login is locked after 5 wrong PINs in a minute: per team name for teams, and per address for the
organizer, so one shared venue address never locks the room. The answer is 429 with a `Retry-After`
header. At start the server retries its first database contact for about 30 seconds before giving up.

The server now opens its port before it touches the database and answers `/health` with "starting"
until it holds the lock, so a Render redeploy over a running server no longer times out. A new
`GET /api/trades/:stockId` returns up to 5000 saved trades; the web app loads it once per company per
login and merges it with the socket's latest 300, so the chart keeps its history after a reconnect.
`scripts/db-backup.sh` and `scripts/db-restore-check.sh` back up and verify the database. A load test
(`LOAD_TEST=1`, `src/tests/load`) drives 50 teams against the real database. README has a kill switch
runbook.

## Phase 12 — Organizer controls and bot monitor

The organizer console can suspend and reinstate a team (typed `SUSPEND`): open orders are cancelled, the
team is disconnected and its login and orders are refused until it is reinstated; holdings stay. The
round card gains an "Event controls" block with **End session** (`END`) and **Hard stop** (`STOP`: pause
the clock and halt every company). A **Bots** page shows the two market bots' cash, holdings, open
orders, orders placed, failed ticks and last order. Suspensions are saved as event-log rows, so there is
no migration. A suspended team cannot join a group. End session is not offered during an intermission, and a repeated
Hard stop request never pauses a clock resumed since.

The Market card has a registration switch: while the market is closed the organizer can pause and resume
registration (`admin:registration`). Paused, `/api/auth/register` answers 403 "Registration is paused.
Ask an organizer." and the registration screen shows it. The switch is saved as a `registration_switch`
row and restored at boot; once the market is opened registration stays closed for good.

## Phase 13 — Write batching and security hardening

Orders and cancels waiting to be saved are now written together, up to 50 in one statement, to stop
the unsaved backlog seen in the load test. Re-run on a local database with a simulated 60ms round trip
(60 teams, one order per team per second): before this change, 1062 writes were unsaved when orders
stopped, taking 69 seconds to catch up; after it, none were. This has not been re-measured on the real
deployment or against Supabase.

A security review (against an isolated local copy, never the live deployment) found two gaps, now
fixed: `_prisma_migrations` is now covered by the same row-level-security defense as every other table
(enabled, no policy, so Supabase's data API would return nothing from it); and `qs`, `body-parser` and
`ws` are pinned via `pnpm-workspace.yaml` overrides to versions without their known denial-of-service
advisories.

Two advisories are left open. `path-to-regexp` (under Express 4) needs Express 5 to fix, and this
app's route patterns are fixed strings, never built from request input. `esbuild` (under `tsx`, which
runs the server, and under Vite) concerns esbuild's own development server, which neither the server
nor the build starts.

## Phase 14 — Quality audit and optimisation

`QUALITY-AUDIT.md` checks the product against 150 signs of careless software, with a verdict and a note
for each, and lists what is still open. What was changed as a result:

**Participant screen.** Three columns: companies and news; the company's price, chart and your own shares,
orders, bank and group; the order ticket and order book. The chart is titled with the company and shows
its price and change, and keeps at least 30 minutes wide so a new market is not a sliver. The order book
shows five price levels. Panels and tables now size themselves to their own width. A locked group panel
shows only why. Log out moved aside, and on a phone cash and the countdown share a row. The login screen
says how the game works in three lines. The confirm step says what a 10% move means in words. If the
screen fails, it says so and offers a reload instead of going blank.

**Organizer console.** It shows how many changes are waiting to be saved. The selected page tab is
readable again, switches are no longer stretched, and it is downloaded only by organizers.

**Server.** Logins last 12 hours, not 4, so a team that registered early is not signed out during the last
session. An error nothing caught now saves the waiting writes before the server exits. Trade history is
sent compressed (5,000 trades: 1,434 kB to about 308 kB). Responses no longer name the server framework.
A refused sale says how many shares are free while short selling is locked. Bot activity shows money the
same way as the rest of the app. Two unused functions were removed.

**Testing and delivery.** Server tests use a local database and refuse a remote one unless told
otherwise, and `pnpm test` now passes that setting through. A workflow runs typecheck, lint, tests and
build on pull requests and pushes.

Compressing live socket messages was tried and left out: it delayed delivery enough to fail live-update
tests, for little saving.

## Phase 15 — Shared trading in groups, sized for 60 logins

Each student has one login, and 60 are expected. In a merged group every member now places and cancels
orders, borrows and repays with the shared money; before, only the captain did and the other members
watched. The captain alone still invites, accepts and splits. Each member keeps their own order rate
limit. The load test and the broadcast timing test now use 60.

Four small points from the last review are also fixed: a locked group panel still shows the answer to
the last action, bot prices are grouped like other money, the test database check also refuses a
`hostaddr` setting, and an unused style name is gone.

## Phase 16 — Organizer back and restart controls

The organizer console can now move the event clock back one step, which changes no money or shares, and
restart any session reached or the whole event, which puts cash, loans, shares, groups and prices back
to how they stood when it began. Trades made in the undone time are hidden, not deleted, and students'
screens reload by themselves. Each control needs its word typed. Skip, close and start messages no
longer say they cannot be undone. No database migration is needed.

## Phase 17 — Fair market and safe stop

A review that attacked a real server found ways to win without trading well. Eight are closed:

- **Trading only while the round runs.** Orders are refused before the round starts and while it is
  paused, also after a server restart. Before, pausing stopped only the clock.
- **Clearer notices.** The announcement that interest "will be charged" is gone, as the organizer decides,
  and the break notice mentions merging only when teams can merge.
- **Price band.** An order more than 10% from the recent price is refused, and a market order stops at the
  same edge. Before, one share could trade at any price.
- **Message limits.** Loan and group requests share the order limit, and every message counts towards a
  wider one. The smallest loan is ₹100.
- **Stop trading.** One press in a bar that stays on screen stops the clock and all orders, and it
  outlasts a restart. It replaces Hard stop and Pause round. Resuming asks for a confirmation.
- **Join codes.** A new login needs a printed code that works once. Removed again in phase 19.
- **Average price for wealth and risk.** Net value, margin calls, short limits and group shares use an
  average weighted by shares, so one small trade cannot move them. The ticker still shows the last trade.
- **Standings.** A member of a group is ranked by its own share, not the whole group's value, and the
  student's header shows that share too. Equal values share a rank. The closing bell saves the final
  standings once, and the console offers them as a CSV file.

## Phase 18 — New visual theme

The dark look is replaced on every screen: a light grey page, a near-black header, and yellow for what is
your own and for the main action. Green and red still mean gains and losses only.

- **Order book as blocks.** Black blocks are buyers, white blocks are sellers, yellow blocks are your own
  shares. One block stands for more shares when the offers grow, and the screen says how many.
- **Trading screen.** The companies are tabs along the top, with the chart, the order book and the order
  ticket together under them. The news moved under the ticket.
- **Front page.** The login page is now a full page that explains the game: an order book to play with, what
  each session adds, a borrowing slider, the rules, and the form with the account a new team starts with.
  The practice market runs in the browser with made-up offers and sends nothing to the server.
- **Organizer console.** The header, the market status and **Stop trading** are one dark band.

No rule changed and no database migration is needed. The list of companies moved from the server to
`packages/shared`, because the front page shows it too.

## Phase 19 — Open registration

A team name and a PIN are enough to register again. The join codes of phase 17 are gone, with their command
and their table, which never reached the shared database. Nothing stops one person from registering several
teams, so check the teams table before opening the market and suspend any that are not real. A registration
sent after closing is still refused before the slow PIN hash.
