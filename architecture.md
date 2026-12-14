# Trade Rush: architecture

How the system is put together, as of `main` after Phase 8 (organizer console). Round orchestration
(Phase 9) is being built on its own branch and is not described here until it merges.

For setup and commands see [README.md](README.md); for status see
[PROJECT-STATUS.md](PROJECT-STATUS.md).

## The system at a glance

```
  Participants (30 to 50)          Organizer (one)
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
| `apps/server/src/domain` | Pure rules: matching, ledgers, margin, breaker, bots, merge and split, news, dividends. No I/O |
| `apps/server/src/services` | The only layer that uses both `domain/` and `db/` |
| `apps/server/src/db` | Prisma client, repositories, the single-server lock |
| `apps/server/src/api` | HTTP routes |
| `apps/server/src/ws` | Socket authentication, event handlers, rooms |
| `apps/server/src/realtime` | What is sent to whom after a change |
| `apps/server/src/scripts` | Organizer terminal commands |
| `apps/web/src` | `views/`, `components/`, `hooks/`, `store/`, `lib/`, `styles/` |
| `packages/shared` | Wire types and rule constants used by both sides |
| `packages/ui` | Shared controls |

## Server

### Memory is the truth

Order books, team ledgers and switches live in memory. An order is checked, matched and settled
synchronously, so it runs whole between any two other changes. The answer goes out at once and the
write is queued.

`services/writeQueue.ts` has a single writer that saves strictly first in, first out. A failed write
is retried with backoff until it succeeds; it is never skipped or overtaken. A normal stop drains the
queue (up to 20 seconds). A crash loses the writes still waiting.

### One server only

At start the server takes a Postgres advisory lock (`db/serverLock.ts`) and waits while another
server holds it. Two servers on one database would overwrite each other's ledgers. A server that
loses the lock to another exits at once.

### An order, step by step

1. The socket handler reads the team from the signed token and maps it to its ledger (a group member
   trades on the group's ledger; only the captain may).
2. `orderService.place` refuses during a break or a halt, then validates the order.
3. It checks the float cap, funds or shares (or the short limit) and self-crossing.
4. `domain/engine` matches by price, then time.
5. All ledger changes are computed first, then committed together, so a refusal leaves memory as it
   was.
6. One write (order, fills, ledgers) goes to the queue.
7. Listeners fire: broadcasts to clients, circuit breaker, margin-call check, organizer snapshot.

Bots and margin-call sales use this same path.

### Services

| Service | Job |
| --- | --- |
| `authService` | Registration, login, organizer login. PINs hashed with scrypt, tokens last 4 hours |
| `marketService` | Whether trading is open; opening it once, from the console or the terminal |
| `orderService` | Books, matching, settlement, recent trades (300 per company) |
| `entityService` | Ledgers: cash, holdings, debt |
| `bankService` | Margin switch, loans, repayments, interest |
| `marginCallService` | Finds teams below the maintenance ratio and closes positions |
| `haltService` | Circuit breaker and manual halts |
| `botService` | The momentum and contrarian bots |
| `groupService` | Breaks, merges and splits |
| `feedService` | News, rumours, dividends |
| `organizerStateService` | The organizer console's snapshot, at most once a second |
| `requestMemory` | A repeated organizer or bank request is answered, not applied twice |

### Restart

At boot the server takes the lock, loads ledgers, books and recent trades, reads whether trading is
open, then replays the saved events: feed, margin switch, bots switch, break, group merges and
splits, and remembered requests. Halts, group invitations and margin-call state in progress are held
in memory only and do not survive a restart.

## Interfaces

### HTTP

| Route | Purpose |
| --- | --- |
| `POST /api/auth/register` | New team (only before the market opens) |
| `POST /api/auth/login`, `/organizer` | Token |
| `GET /api/auth/name-status` | Whether a team name is taken |
| `GET /api/companies` | The companies (needs a token) |
| `GET /health` | Liveness |

### Socket events

The names and payloads are typed in `packages/shared/src/types.ts`.

| Direction | Events |
| --- | --- |
| Team to server | `stock:subscribe`, `stock:unsubscribe`, `order:submit`, `order:cancel`, `loan:borrow`, `loan:repay`, `group:invite`, `group:respond`, `group:split` |
| Organizer to server | `admin:open`, `admin:news`, `admin:rumour`, `admin:dividend`, `admin:margin`, `admin:halt`, `admin:bots`, `admin:interest`, `admin:break`, `admin:split` |
| Server to clients | market status, portfolio, open orders, book, trades, feed, dividend receipts, halts, margin calls, group state |
| Server to organizer only | `admin:state` |

Rooms: one per role, one per ledger and one per company. Identity comes only from the signed token.
On reconnect the server resends snapshots and the client subscribes again.

## Database

Prisma schema in `apps/server/prisma/schema.prisma`.

| Table | Holds |
| --- | --- |
| `User` | Login: team code, PIN hash, role |
| `Entity` | A ledger: cash and debt (a team, a group or a bot) |
| `Position` | Shares held per ledger and company; negative when short |
| `Stock` | The six companies and opening prices |
| `Order`, `Trade` | Every order and fill; `Trade.seq` keeps fill order |
| `EventLog` | Feed items and ledger events (loans, interest, switches, breaks, merges, splits, halts) |
| `MarketState` | One row: is trading open |
| `Round` | Not used yet |

Money is stored as decimals. In memory it is rounded to whole paise where it is split.

## Web app

`router.tsx` picks a page from the session: login, participant screen or organizer console.

The data flows one way. `lib/socketClient.ts` receives events, a hook (`useSocket`, `useOrganizer`)
writes them into a small store (`store/createStore.ts`, read through `useSyncExternalStore`), and
components read the store through hooks. Components do not keep their own copy of live data. The
price chart builds candles and moving averages in the browser from the trades already received.

Colours, spacing and type come from `styles/tokens.css`.

## Known limits

- No login or order rate limiting yet.
- The server does not retry the database if it is down at start.
- One database is shared by local development, tests and the deployed server.
- No big screen.
