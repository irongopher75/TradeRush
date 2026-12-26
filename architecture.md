# Trade Rush: architecture

How the system is put together, on the branch this file is read from.

For setup and commands see [README.md](README.md); for status see
[PROJECT-STATUS.md](PROJECT-STATUS.md).

## The system at a glance

```
  Participants (60)                Organizer (one)
        browser                        browser                 terminal scripts
           \                              |                          |
            \    HTTPS (login)            |                          |
             \   WebSocket (everything)   |                          |
              v                           v                          v
        +----------------------------------------------------------------+
        | Server: one always-on Node process (Express + Socket.IO)       |
        |   memory: order books, ledgers, halts, groups  (the truth)     |
        |   write queue: saves every change, in order                    |
        +----------------------------------------------------------------+
                                       |
                                       v
                        Postgres on Supabase (the record)
```

| Part | Technology | Host |
| --- | --- | --- |
| Web app | React, TypeScript, Vite, CSS modules, lightweight-charts | Vercel (static files) |
| Server | Node, Express, Socket.IO, Prisma | Render |
| Database | PostgreSQL | Supabase |

The server cannot be serverless: it holds the market in memory and keeps connections open.

## Repository layout

| Path | Contents |
| --- | --- |
| `apps/server/src/domain` | Pure rules: matching, ledgers, margin, breaker, bots, merge and split, news, dividends, round schedule. No I/O |
| `apps/server/src/services` | The only layer that uses both `domain/` and `db/` |
| `apps/server/src/db` | Prisma client, repositories, the single-server lock |
| `apps/server/src/api` | HTTP routes |
| `apps/server/src/ws` | Socket authentication, event handlers, rooms |
| `apps/server/src/realtime` | What is sent to whom after a change |
| `apps/server/src/scripts` | Organizer terminal commands |
| `apps/web/src` | `views/`, `components/`, `hooks/`, `store/`, `lib/`, `styles/` |
| `packages/shared` | Wire types, rule constants and the list of companies, used by both sides |
| `packages/ui` | Shared controls |
| `.github/workflows` | Typecheck, lint, tests and build on pull requests and pushes |

## Server

### Memory is the truth

Order books, team ledgers and switches live in memory. An order is checked, matched and settled
synchronously, so it runs whole between any two other changes. The answer goes out at once and the
write is queued.

`services/writeQueue.ts` has a single writer that saves strictly first in, first out. A failed write
is retried with backoff until it succeeds; it is never skipped or overtaken. A normal stop drains the
queue (up to 20 seconds). An error that nothing caught stops the server the same way, then exits
with a failure so the host restarts it. A process that is killed loses the writes still waiting.

Orders and cancels waiting together are saved as one statement, at most 50 at a time, so a backlog
costs one database round trip per batch instead of one per order. A batch is saved whole or not at
all, and a retry repeats exactly the same batch. Feed items, ledger events and group changes are saved
one at a time, and no batch crosses one.

### One server only

At start the server takes a Postgres advisory lock (`db/serverLock.ts`) and waits while another
server holds it. Two servers on one database would overwrite each other's ledgers. A server that
loses the lock to another exits at once.

### An order, step by step

1. The socket handler reads the team from the signed token and maps it to its ledger (a group member
   trades on the group's ledger, as every member may; the message limits stay per login).
2. `orderService.place` refuses unless the round is running, then during a break or a halt, then
   validates the order.
3. It checks the price band, the float cap, funds or shares (or the short limit) and self-crossing.
4. `domain/engine` matches by price, then time. A market order stops at the edge of the price band.
5. All ledger changes are computed first, then committed together, so a refusal leaves memory as it
   was.
6. One write (order, fills, ledgers) goes to the queue.
7. Listeners fire: broadcasts to clients, circuit breaker, margin-call check, organizer snapshot.

Bots and margin-call sales use this same path.

### Last price and mark

Two prices are kept apart. The **last price** is the last trade: the ticker, chart, breaker, price band,
bots and dividend limit read it. The **mark** is what a share counts for in wealth and risk: net value,
margin ratio and calls, short limits, group shares and the standings read it, so one share cannot move
them. `markOf` in `packages/shared` works it out from a company's recent trades and nothing else: an
average weighted by shares over a window before the last trade, made up to a least number of shares from
older trades and the opening price. It moves only when the company trades, so a break or a restart does
not change it. The browser runs the same function on the same trades, so no mark is sent. On the server
`services/marks.ts` keeps each result until the company's trades change.

### Who is winning

`domain/regulator/standings.ts` is the one ranking rule: a member of a group owns its share of the group's
ledger. The organizer's table reads it live. When the round ends, `roundService` keeps one copy with the
time, inside the same `round` event that records the end, so an ended round is never saved without its
standings. Going back or restarting drops the copy. The browser turns it into a CSV file.

### Services

| Service | Job |
| --- | --- |
| `authService` | Registration, login, organizer login. PINs hashed with scrypt, tokens last 12 hours. Registration needs an unused join code, checked before the slow hash and claimed in the same transaction as the new login. It is also refused while the organizer has paused it |
| `joinCodes` | Makes the single-use join codes for the `join:codes` command and counts them |
| `registrationService` | The organizer's pause on registration (`admin:registration`), kept in memory, saved as a `registration_switch` event-log row, restored at boot; refused once the market is open |
| `marketService` | Whether trading is open; opening it once, from the console or the terminal |
| `orderService` | Books, matching, settlement, recent trades (300 per company) |
| `entityService` | Ledgers: cash, holdings, debt |
| `bankService` | Margin switch, loans, repayments, interest |
| `marginCallService` | Finds teams below the maintenance ratio and closes positions |
| `marks` | The mark of each company, worked out once per change of its trades |
| `haltService` | Circuit breaker, price band and manual halts |
| `botService` | The momentum and contrarian bots; `snapshot()` feeds the organizer's Bots page |
| `groupService` | Breaks, merges and splits |
| `feedService` | News, rumours, dividends |
| `organizerStateService` | The organizer console's snapshot, at most once a second, including the count of unsaved writes (pushed until it reaches zero) |
| `requestMemory` | A repeated organizer or bank request is answered, not applied twice |
| `roundService` | The event clock: steps, breaks, unlocks, organizer controls; whether orders are taken at all; the final standings |
| `restartService` | Keeps the starting point of the event and of each session, and puts ledgers, groups and prices back to one |
| `roundLedger` | Saves and reads the round's state |

### Round orchestration

`domain/rounds/roundStateMachine.ts` is pure. It builds the schedule (three sessions of block, break,
block, break, block, an intermission between sessions, then a closing step) and applies start, pause,
resume, tick, skip and extend to a state of phase (`waiting`, `running`, `paused`, `ended`), step and
time spent in it. `domain/rounds/features.ts` says which session opens each feature.

Orders are taken only while the phase is `running`. The organizer's stop is `round:pause`, so there is one
way to stop the market, and it is saved.

`roundService` owns one timer that ticks every second and advances by the time actually passed, so
late ticks do not add up. When a step begins it sets the market break, and at the start of a session
it clears overrides, announces what opened and, for Session 3, switches margin trading on. Each
Session 3 break raises the interest prompt. `round:start` switches the bots on once. The clock never
charges interest and never touches circuit breakers.

**Gates.** The services that already guard an action ask the round first: `feedService` (rumours,
dividends), `bankService` (loans), `entityService` (a sale that would be short) and `groupService`
(invitations and acceptances). A gate refuses only while the round is running or paused. After the
closing bell `groupService` keeps the break closed for good and refuses invitations.

### Going back and restarting

`round:back` moves only the clock one step, and sets the break and margin switch to match it. After an
early closing bell it returns to the step that was cut short.

`round:restart` also restores data. `restartService` keeps a **starting point** (every ledger, group and
each company's recent trades) when the market opens and when each session first begins, saved as a
`checkpoint` event-log row. A restart, in one step in memory: cancels resting orders, puts the ledgers,
groups and prices back, empties any group formed since, lifts halts, and clears margin calls and the
bots' price samples. It is saved through the write queue as one `restart` statement: the restored
ledgers and positions, and a row naming the undone stretch of time. `tradeRepo` leaves out trades in an
undone stretch, so nothing is deleted. Once it is saved the server sends `market:epoch`, and a
participant's page that sees the number change reloads. At boot both kinds of row are replayed.

### Restart

At boot the server takes the lock, loads ledgers, books and recent trades, reads whether trading is
open, then replays the saved events: feed, margin switch, bots switch, break, group merges and
splits (and the memberships a restart put back), starting points, and remembered requests. Halts, group invitations and margin-call state in progress are held
in memory only and do not survive a restart.

The round is saved as a `round` ledger event on every change, and at least every 10 seconds while it
runs; the latest one is the round at boot. A round that was running comes back **paused**, so time the
server was down is never counted, and at most about 10 seconds of elapsed time are lost. No order is
taken until the organizer resumes it. In Session 3 the restart switches margin trading on again.

## Interfaces

### HTTP

| Route | Purpose |
| --- | --- |
| `POST /api/auth/register` | New team, with an unused join code (only before the market opens) |
| `POST /api/auth/login`, `/organizer` | Token |
| `GET /api/auth/name-status` | Whether a team name is taken |
| `GET /api/companies` | The companies (needs a token) |
| `GET /api/trades/:stockId` | A company's saved trade history (needs a token; compressed with gzip when accepted) |
| `GET /health` | Liveness |

### Socket events

The names and payloads are typed in `packages/shared/src/types.ts`.

| Direction | Events |
| --- | --- |
| Team to server | `stock:subscribe`, `stock:unsubscribe`, `order:submit`, `order:cancel`, `loan:borrow`, `loan:repay`, `group:invite`, `group:respond`, `group:split`; all limited per login |
| Organizer to server | `admin:open`, `admin:news`, `admin:rumour`, `admin:dividend`, `admin:margin`, `admin:halt`, `admin:bots`, `admin:registration`, `admin:interest`, `admin:break`, `admin:split`, `admin:suspend`, `admin:reinstate` |
| Organizer to server (round) | `round:start`, `round:pause`, `round:resume`, `round:skip`, `round:back` (typed word `BACK`), `round:restart` (typed word `RESTART`), `round:extend`, `round:override`, `round:endSession` (typed word `END`), `round:close` |
| Server to clients | market status, portfolio, open orders, book, trades, feed, dividend receipts, halts, margin calls, group state, `round:state`, `market:epoch`, `session:replaced`, `account:suspended` |
| Server to organizer only | `admin:state` |

**Starting.** `startingServer.ts` opens the HTTP port before the database is touched and answers
`/health` with "starting" and 503 to everything else; `serve` swaps in the real app once the lock is held
and the state is loaded. This lets Render stop the old server, which frees the lock.

**Trade history.** `GET /api/trades/:stockId` (bearer token) returns up to `TRADE_HISTORY_LIMIT` saved trades,
oldest first, because the socket sends only the latest `RECENT_TRADES_LIMIT`. The web app fetches it once
per company per login and merges by trade id.

**Login lockout.** `api/loginGuard.ts` counts wrong-PIN answers (401) with the same `RateLimiter`: per team
name on `/api/auth/login`, per address on `/api/auth/organizer`, 5 a minute, then 429. The server sets
`trust proxy` so the address is the caller's behind Render. Counts are in memory.

**Suspension.** `services/suspensionService.ts` holds the set of teams the organizer has suspended. Suspending
needs the typed word and a team on its own ledger (a group is split first); it cancels the team's open orders,
sends `account:suspended` and closes its connection. A suspended team is refused at login (403), at socket
connect (`suspended`) and on order, cancel and loan events, and `GroupService` refuses a merge with it. Each change is one `suspend` or `reinstate`
EventLog row (no schema change), replayed oldest first at boot. Holdings, cash and history are untouched.

**Message limits and sessions.** `domain/engine/rateLimiter.ts` is a pure sliding window. `ws/index.ts` checks
every message from a participant before its handler runs: at most `MESSAGE_RATE_MAX` of any kind, and at
most `ORDER_RATE_MAX` orders, loan requests and group requests together, in any `ORDER_RATE_WINDOW_MS`.
The count is per login, not per connection. A refusal answers with `code: "rate_limited"`. Bots and
forced margin-call sales do not use the socket, so are not limited. When a team connects, any older
connection of the same team is sent `session:replaced` and closed; organizers may have several.

`round:state` carries the phase, step label, time left, session and unlocked features. It is sent to
every socket on connect and on each change, not every second; the browser counts down in between.
The organizer's fuller round state (next step, interest prompt, whether override is allowed) is part
of `admin:state`. Each `round:*` event carries a request id; skip, close and override also carry
their typed word.

Rooms: one per role, one per ledger and one per company. Identity comes only from the signed token.
On reconnect the server resends snapshots and the client subscribes again.

## Database

Prisma schema in `apps/server/prisma/schema.prisma`.

| Table | Holds |
| --- | --- |
| `User` | Login: team code, PIN hash, role |
| `JoinCode` | One row per printed code, and the login that used it |
| `Entity` | A ledger: cash and debt (a team, a group or a bot) |
| `Position` | Shares held per ledger and company; negative when short |
| `Stock` | The six companies and opening prices |
| `Order`, `Trade` | Every order and fill; `Trade.seq` keeps fill order |
| `EventLog` | Feed items and ledger events (loans, interest, switches, breaks, merges, splits, halts, round state with the final standings, session starting points, restarts) |
| `MarketState` | One row: is trading open |
| `Round` | Not used yet |

Money is stored as decimals. In memory it is rounded to whole paise where it is split.

## Web app

`router.tsx` picks a page from the session: login, participant screen or organizer console.

The data flows one way. `lib/socketClient.ts` receives events, a hook (`useSocket`, `useOrganizer`)
writes them into a small store (`store/createStore.ts`, read through `useSyncExternalStore`), and
components read the store through hooks. Components do not keep their own copy of live data. The
price chart builds candles and moving averages in the browser from the trades already received, and
`useMarks` works out each mark from them.

Colours, spacing and type come from `styles/tokens.css`. The page is light grey. `styles/ground.module.css`
lays a region on another ground by giving the same tokens other values: near-black for each screen's header
and for alerts, yellow for the login form. Yellow marks what is the student's own and the one main action;
green and red mean gains and losses only.

On a wide window the participant screen has the companies as tabs along the top. The chosen company's chart
and order book stand under them, with the order ticket on their right; the student's tables, bank and group
are below, and the news is under the ticket. A phone shows either the list and the student's figures, or
the chosen company and its ticket. A `Card` is a size container, so tables and panels lay out by the width
they are given, not the window's.

The order book (`components/PriceLadder`) is a table drawn as blocks: buyers black, sellers white, the
student's own shares yellow. `lib/blocks.ts` picks how many shares one block stands for, so that the
largest offer is never taller than eight blocks.

The front page (`views/LoginView`) holds the form and, before it, one component for each section:
`MarketDemo`, `EventDay`, `BorrowingGuide`, `GameRules`, `OpeningAccount`. They share `styles/front.module.css`
and take their figures from the rule constants in `packages/shared`. `lib/demoMarket.ts` is a pretend market
that lives in the browser only: it follows the real rules and never contacts the server.
`components/MarketDemo/bookView.ts` draws it on a canvas, one block for each share. The live order book does
not use either.

The organizer console is loaded only when an organizer signs in. Its status and **Stop trading** sit in a bar
that stays on screen while the page scrolls. `components/ErrorBoundary` wraps the app:
a rendering error shows a message and a reload button.

## Known limits

- Orders carry no request id, so a resent order is placed twice. The web app does not resend.
- Round requests are remembered in memory only, so a request retried across a restart can act twice.
- A restart of a session or the event does not remove posted news, rumours or dividend notices.
- In a compressed run (`ROUND_TIME_SCALE`) the on-screen countdown is not scaled: it counts real
  seconds and jumps when the next message arrives.
- At start only the first contact with the database is retried; if it stays unreachable the server exits.
- Live socket messages are not compressed.
- One database is shared by local development and the deployed server. Server tests use a local database
  and refuse a remote one unless overridden (`src/tests/testDatabase.ts`).
- No big screen.
