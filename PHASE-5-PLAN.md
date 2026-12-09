# Phase 5 Implementation Plan: news, rumours and dividends

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Organizers log in and post news, rumours and dividends over the live connection. Every participant sees them at once. A dividend credits cash to holders exactly. Nothing moves a price.

**Architecture:** An organizer is a `User` with role `admin` and no entity. Their token opens an admin socket that may only emit three events. A new `FeedService` keeps the latest 50 items in memory, answers repeats of a request id with the first result, and hands one write per item (a dividend carries its cash credits) to the existing write queue, which saves in the background. The web app gets one feed store, a News card and a news strip.

**Tech Stack:** Node, Express, Socket.IO 4.8, Prisma 6 raw SQL, React 18, Vite, Vitest (as in phase 4).

**Spec:** `PHASE-5-DESIGN.md` (repo root). Builds on `PHASE-4-DESIGN.md`. Read both.

## Global Constraints

- Stack in `CLAUDE.md` section 1 is fixed. Layers: `domain/` has no I/O; `services/` is the only layer calling both `domain/` and `db/`; every `components/<Name>/` holds its component, stylesheet and a test file; new files go where `CLAUDE.md` section 2 says.
- Design discipline: tokens from `styles/tokens.css` and `packages/ui` only. No inline styles, no ad hoc hex. None of the 50 anti-patterns in `CLAUDE.md` section 6.
- Gain, loss, warn and accent colors keep their meanings. Rumour and news labels are neutral.
- Money in rupees with Indian grouping and paise (`formatMoney`); times as 24-hour `HH:mm` in the viewer's time zone.
- Memory is the truth; saving is in the background through the write queue (`CLAUDE.md` section 1). Never write to the database from a request path except through the queue, except one-off CLI commands that run with no server (`organizer:create`).
- No schema migration: `EventLog` and nullable `User.entityId` already exist.
- Plain text only for every feed field. Headline 1 to 140 characters, body at most 500, trimmed.
- Never log passphrases, hashes or tokens.
- The dev database in `apps/server/.env` holds only six companies; tests may use it, must clean up everything they create, must not write `MarketState`. Never print the connection string. Never run `market:open` in tests.
- Conventional commits. No push or merge without the owner's say-so.

## Review Focus

- A rumour posted changes no book, trade list, price or portfolio (Task 4).
- A dividend counts shares reserved in open sell orders, skips entities holding none, and gives exact paise for amounts like 20 shares x ₹0.10 (Task 5).
- The same `requestId` sent twice (dropped connection, retry) pays and posts once and returns the first result (Tasks 4, 5, 6).
- A participant token cannot emit admin events; an admin socket cannot order or subscribe to a company; a wrong organizer passphrase and an unknown organizer give the same refusal (Tasks 2, 3).
- A late joiner and a reconnecting client get the latest items; a restart keeps the feed and the credited cash (Tasks 4, 5, 9).
- Feed text that looks like HTML shows as text (Task 8).

## File structure

Server (`apps/server/src/`): `domain/market/news.ts` (parse and clean a post), `domain/market/dividends.ts` (parse an amount, plan credits), `services/feedService.ts`, `db/repositories/feedRepo.ts`, `db/repositories/saveWrite.ts` (the one queue's write type), `ws/handlers/admin.ts`, `scripts/{organizerCreate,newsPost,rumourPost,dividendPay,organizerClient,prompt}.ts`, tests beside the existing ones in `tests/`.
Shared: `packages/shared/src/{types,constants}.ts`.
Web (`apps/web/src/`): `store/feedStore.ts`, `components/NewsFeed/`, `components/NewsStrip/`, edits to `hooks/useSocket.ts`, `lib/format.ts`, `views/ParticipantView/`.

---

### Task 1: Shared contracts

**Files:** Modify `packages/shared/src/types.ts`, `packages/shared/src/constants.ts`; fix the type ripple of `TokenClaims.entityId` becoming optional in `apps/server/src/ws/handlers/orders.ts`, `apps/server/src/ws/index.ts`, `apps/server/src/services/authService.ts` (minimum edits so everything typechecks; behaviour unchanged).

**Interfaces — Produces (exact):**
```ts
export type FeedType = "news" | "rumour" | "dividend";
export interface FeedItem { id: string; type: FeedType; stockId?: string; headline: string;
  body?: string; /** rupees per share, dividends only */ perShare?: number; postedAt: number }
export interface PostFeedPayload { requestId: string; stockId?: string; headline: string; body?: string }
export interface DividendPayload { requestId: string; stockId: string; perShare: number; preview?: boolean }
export interface DividendPreview { holders: number; shares: number; total: number }
export interface DividendReceipt { itemId: string; stockId: string; amount: number }
export interface OrganizerRequest { name: string; passphrase: string }
export type AdminResult =
  | { ok: true; item: FeedItem } | { ok: true; preview: DividendPreview } | { ok: false; error: string };
export type AdminAck = (response: AdminResult) => void;
// TokenClaims: entityId becomes optional (an organizer has none).
// ClientToServerEvents += "admin:news" | "admin:rumour": (p: PostFeedPayload, ack: AdminAck) => void;
//                         "admin:dividend": (p: DividendPayload, ack: AdminAck) => void;
// ServerToClientEvents += "feed:recent": (items: FeedItem[]) => void   // oldest first
//                         "feed:item": (item: FeedItem) => void
//                         "dividend:received": (receipt: DividendReceipt) => void
export const FEED_HEADLINE_MAX = 140; export const FEED_BODY_MAX = 500;
export const FEED_RECENT_LIMIT = 50;
export const ORGANIZER_PASSPHRASE_MIN = 12; export const ORGANIZER_PASSPHRASE_MAX = 128;
export const ORGANIZER_PREFIX = "organizer:";
```

- [ ] Step 1: Add the types and constants above (verbatim).
- [ ] Step 2: Make `pnpm typecheck` pass by narrowing `entityId` where the server reads it: the order handlers read it once at registration (`const { entityId } = socket.data; if (!entityId) return;` before registering), the handshake keeps requiring an entity for non-admin tokens, `verifyToken` returns `entityId` only when it is a string.
- [ ] Step 3: `pnpm typecheck && pnpm lint && pnpm test` pass (no behaviour change). Commit `feat: shared contracts for the feed and organizer accounts`.

---

### Task 2: Organizer accounts

**Files:** Modify `services/authService.ts`, `db/repositories/userRepo.ts`, `api/routes/auth.ts`, `apps/server/package.json`; Create `scripts/organizerCreate.ts`, `scripts/prompt.ts` (hidden-input prompt and yes/no prompt, used again in Task 6); Test `tests/services/authService.test.ts`, `tests/api/app.test.ts`.

**Interfaces:**
- Consumes: `hashPin`/`pinMatches` in `authService.ts` (rename not needed; they hash any string), `parseName`.
- Produces: `AuthService.organizerLogin(request: unknown): Promise<Session>`; `AuthService.createOrganizer(name: string, passphrase: string): Promise<void>`; `userRepo.createOrganizer(params: { teamCode: string; pinHash: string }): Promise<boolean>` (false if the code exists); `POST /api/auth/organizer`; script `organizer:create "<name>"` (prompts for the passphrase twice, hidden). A session for an organizer has `role: "admin"`, `teamName` the cleaned name, and a token with no `entityId`.

- [ ] Step 1: Tests first. `createOrganizer` stores a `User` with `teamCode` `organizer:<normalized name>`, role `admin`, no entity, and a hash that is not the passphrase. `organizerLogin` returns a session for the right passphrase; a wrong passphrase and an unknown name give the identical 401 `Wrong name or passphrase.`; a passphrase under 12 or over 128 characters, and a non-object body, give 400. A participant's PIN and name never log in as an organizer, and an organizer's name and passphrase never log in through `/api/auth/login` (401). `POST /api/auth/organizer` answers 200 with a session; 400 for malformed bodies.
- [ ] Step 2: Implement. Reuse `parseName` for the name; the stored `teamCode` is `ORGANIZER_PREFIX + teamCode` (the colon cannot occur in a participant name, so the two never collide).
- [ ] Step 3: `organizer:create` script wired in `package.json`: refuses a duplicate name, never prints the passphrase or hash, disconnects Prisma in `finally` (copy the shape of `scripts/resetPin.ts`).
- [ ] Step 4: Full gate passes. Commit `feat: organizer accounts and login`.

---

### Task 3: Admin sockets

**Files:** Modify `ws/index.ts`, `ws/types.ts` (if needed), `ws/handlers/orders.ts` (guard only); Create `ws/handlers/admin.ts` (registration function with empty handlers answering a refusal for now: handlers are filled in Tasks 4 and 5); Test `tests/ws/realtime.test.ts` (or a new `tests/ws/admin.test.ts` using the same harness).

**Interfaces — Produces:** `registerAdminHandlers(io: MarketServer, socket: MarketSocket, deps: { feed: FeedService; orders: OrderService }): void` — Task 3 declares it with `deps: object` and no behaviour; Tasks 4 and 5 give it its type and handlers.

- [ ] Step 1: Tests first. An organizer token connects; it receives `market:status` and no `portfolio:update`, `orders:open`, `book:update` or `trades:recent`; `stock:subscribe` from it does nothing (no book or trades arrive); `order:submit` from it gets no result and places nothing. A participant token connects as before and `admin:news`, `admin:rumour`, `admin:dividend` from it get an `{ ok: false, error }` refusal or nothing, and change nothing. A participant token for an unknown entity is still refused. An admin token with a valid signature but role `participant` and no entity is refused.
- [ ] Step 2: Implement in `ws/index.ts`: the handshake accepts `role === "admin"` without an entity and requires a known entity for every other role; the connection handler for an admin joins `roleRoom("admin")`, emits `market:status`, registers only admin handlers and returns early; participants register order handlers as before. Admin handlers also check `socket.data.role === "admin"` themselves.
- [ ] Step 3: Full gate passes. Commit `feat: admin sockets that cannot trade or subscribe`.

---

### Task 4: The feed (news and rumours)

**Files:** Create `domain/market/news.ts`, `services/feedService.ts`, `db/repositories/feedRepo.ts`, `db/repositories/saveWrite.ts`; Modify `services/orderService.ts` (queue type only), `index.ts`, `ws/index.ts`, `ws/handlers/admin.ts`, `realtime/broadcast.ts`; Test `tests/domain/news.test.ts` (or beside the domain file), `tests/services/feedService.test.ts`, `tests/ws/admin.test.ts`.

**Interfaces — Produces:**
```ts
// domain/market/news.ts — pure; throws FeedRejected (exported from services? no: define it in domain/market/news.ts)
export class FeedRejected extends Error {}
export function parsePost(payload: unknown, stockIds: ReadonlySet<string>):
  { requestId: string; stockId?: string; headline: string; body?: string };
// db/repositories/saveWrite.ts
export type Write = settlementRepo.Write | { feed: feedRepo.FeedWrite };
export const save: (write: Write) => Promise<void>;     // dispatches to settlementRepo.save or feedRepo.saveFeed
// db/repositories/feedRepo.ts
export interface FeedWrite { item: FeedItem; credits: Entity[] }   // credits: Task 5; empty for news
export function saveFeed(write: FeedWrite): Promise<void>;          // ONE statement, safe to repeat
export function findRecent(limit: number): Promise<FeedItem[]>;     // oldest first
// services/feedService.ts
export class FeedService {
  constructor(deps: { writes: WriteQueue<Write>; entities: EntityService; companies: Company[];
    lastPrice: (stockId: string) => number | undefined; isTradingOpen: () => boolean });
  load(items: FeedItem[]): void;                 // at boot
  recent(): FeedItem[];                          // up to FEED_RECENT_LIMIT, oldest first
  post(type: "news" | "rumour", payload: unknown): { item: FeedItem; fresh: boolean };
}
// realtime/broadcast.ts
export function broadcastFeedItem(io: MarketServer, item: FeedItem): void;   // io.emit("feed:item", item)
```
`saveFeed` writes one `EventLog` row (`id` = item id, `type` = item type, `payload` JSON `{stockId?, headline, body?, perShare?}`, `createdAt` = `postedAt`) and, for Task 5, the cash of each credited entity, all in ONE statement, and writes nothing if the row id already exists (copy the pattern of `settlementRepo.saveOrder`: a guarded `input` CTE, `$queryRaw` tagged template only). `findRecent` orders by `createdAt, id`.

- [ ] Step 1: Domain tests, then `parsePost`: trims; refuses a missing or non-string `requestId` (1 to 64 chars), an empty or over-long headline or body, a non-string body, an unknown `stockId`, any non-object payload; plain text kept as typed (no tag stripping).
- [ ] Step 2: `FeedService` tests (no database; fake queue): `post` assigns a uuid and `postedAt`, keeps the latest 50 oldest-first, pushes exactly one `{ feed }` write with no `saving` keys, and returns `fresh: true`; the same `requestId` again returns the first item with `fresh: false` and pushes nothing (remember the latest 200 ids, the oldest forgotten first); a rumour pushes the same kind of write with type `rumour`; **posting a rumour leaves `OrderService` books, trades, every portfolio and all prices unchanged** (a test with a live `OrderService`, comparing snapshots before and after).
- [ ] Step 3: Repo tests against the dev database: `saveFeed` writes the row; repeating it changes nothing; `findRecent` returns it with its fields intact; the statement count with Prisma query events is exactly 1 (as in `settlementRepo` tests); clean up the rows.
- [ ] Step 4: Wire: `OrderService` and `index.ts` use `WriteQueue<Write>` with `saveWrite.save` (the one queue); boot loads `feedRepo.findRecent(FEED_RECENT_LIMIT)` into `FeedService.load` and passes the company list; `ws/index.ts` sends `feed:recent` to every connecting socket (participant and admin); `admin:news` and `admin:rumour` handlers: refuse non-admins, call `feed.post`, answer `{ ok: true, item }`, and broadcast the item with `broadcastFeedItem` only when `fresh` (before the save, since the service returns at once); a `FeedRejected` becomes `{ ok: false, error: message }`; anything else is logged and answered with `The post could not be sent. Try again.`.
- [ ] Step 5: WS tests: an organizer posts news and a rumour; 50 connected participant sockets all receive `feed:item` within 1 second, and the ack comes back without waiting for the save (hold the queue with a blocked write in the test); a socket that connects afterwards gets `feed:recent` with the items; a repeated `requestId` broadcasts nothing the second time; a bad payload gets `{ ok: false }`.
- [ ] Step 6: Full gate passes. Commit `feat: news and rumours reach every screen at once`.

---

### Task 5: Dividends

**Files:** Create `domain/market/dividends.ts`; Modify `services/entityService.ts` (add `all(): Entity[]`), `services/feedService.ts`, `ws/handlers/admin.ts`, `realtime/broadcast.ts`, `db/repositories/feedRepo.ts` (credits); Test `tests/domain/dividends.test.ts`, extend the service, repo and WS tests.

**Interfaces — Produces:**
```ts
// domain/market/dividends.ts — pure
export function parsePerShare(value: unknown, lastPrice: number): number; // finite, > 0, whole paise, <= lastPrice; throws FeedRejected
export interface Credit { entity: Entity; quantity: number; amount: number }
export function planDividend(entities: Iterable<Entity>, stockId: string, perShare: number):
  { credits: Credit[]; shares: number; total: number };   // skips quantity 0; amount = roundMoney(quantity * perShare)
// FeedService
dividend(payload: unknown): { item: FeedItem; credits: { entityId: string; amount: number }[];
  preview: DividendPreview; fresh: boolean };   // payload.preview === true: nothing is applied or saved, item is a draft with fresh false
// realtime/broadcast.ts
export function broadcastDividend(io: MarketServer, orders: OrderService,
  itemId: string, stockId: string, credits: { entityId: string; amount: number }[]): void;
```
`FeedService.dividend` refuses while `!isTradingOpen()` (`Dividends are paid once trading has opened.`) and refuses an unknown company. It applies all credits to memory in one synchronous step (`EntityService.commit`), then pushes one `{ feed: { item, credits: [updated entities] } }` write with no keys. `last price` is `lastPrice(stockId)` ?? the company's `openingPrice`. A repeated `requestId` returns the first outcome with `fresh: false` and applies nothing. `broadcastDividend` emits `dividend:received` `{ itemId, stockId, amount }` to each holder's entity room and their usual `portfolio:update`.

- [ ] Step 1: Domain tests: `parsePerShare` accepts 2.5 and 0.01; refuses 0, negative, NaN, a string, 0.001, 2.505, and a value above the last price; `planDividend` credits `20 x 0.10` as exactly 2.00, counts every holder once, skips a holder of 0, leaves entity debt and other holdings untouched, includes shares that are reserved in open sell orders (holdings are what is held, not what is free).
- [ ] Step 2: Service tests: applies credits to `EntityService` in one step; nothing happens (no credit, no write) when trading is closed, the company is unknown or the amount is refused; `preview: true` returns holders, shares and total and changes nothing; a repeated `requestId` credits once; with the write queue blocked the credit is already visible in memory and `portfolio` shows no `saving` for the holder.
- [ ] Step 3: Repo tests (dev database): `saveFeed` with credits updates each credited entity's cash to the given absolute value and writes the row in the same statement; repeating changes nothing; a credit for a missing entity fails the whole statement and writes no row; exactly one statement; clean up (create test entities with an `E2E-` or `TEST-` prefix and delete them).
- [ ] Step 4: Handler `admin:dividend`: same refusal and error shape as Task 4; with `preview` answers `{ ok: true, preview }` and broadcasts nothing; otherwise answers `{ ok: true, item }`, broadcasts the item and `broadcastDividend` only when `fresh`.
- [ ] Step 5: WS test: two participants, one holding a company and one not (set up through the existing test fixtures); the organizer pays a dividend; the holder gets `dividend:received` and a `portfolio:update` with the exact new cash; the other gets only the feed item; books, trades and prices are unchanged; after `flush()` the database holds the new cash and the feed row; a participant token cannot call it.
- [ ] Step 6: Full gate passes. Commit `feat: dividends credit holders exactly and save with their feed item`.

---

### Task 6: Organizer command-line tools

**Files:** Create `scripts/organizerClient.ts`, `scripts/newsPost.ts`, `scripts/rumourPost.ts`, `scripts/dividendPay.ts`; Modify `apps/server/package.json` (scripts `news:post`, `rumour:post`, `dividend:pay`); Test `tests/scripts/organizerClient.test.ts`.

**Interfaces:**
- Consumes: `POST /api/auth/organizer`, `GET /api/companies` (needs a bearer token; an admin token is accepted), `scripts/prompt.ts` from Task 2, the three socket events.
- Produces: `organizerClient.ts` exports `login(serverUrl: string, name: string, passphrase: string): Promise<{ token: string }>` and `send(serverUrl: string, token: string, event: "admin:news" | "admin:rumour" | "admin:dividend", payload: PostFeedPayload | DividendPayload): Promise<AdminResult>`. `send` opens a socket, emits, waits up to 15 seconds for the ack, and on no answer reconnects and resends **the same payload (same `requestId`)** up to 2 more times; after that it throws `Error("Unknown. Check the feed before trying again.")`.
- Usage: `pnpm --filter @trade-rush/server news:post "<headline>" [--company SYM] [--body "<text>"]`, same for `rumour:post`, and `dividend:pay <SYM> <amountPerShare>`. The server address is `SERVER_URL` (default `http://localhost:4000`); the name is `ORGANIZER_NAME` or a prompt; the passphrase is `ORGANIZER_PASSPHRASE` or a hidden prompt. The tools must not import `config/env.ts` (it needs `JWT_SECRET`).

- [ ] Step 1: Tests with a real in-process server (reuse the harness of `tests/ws/`): `login` returns a token for the right passphrase and throws the server's message for a wrong one; `send` returns the item; a first answer that never arrives (server drops the ack once) is retried with the same `requestId` and posts once; three silent attempts throw the `Unknown...` message.
- [ ] Step 2: Implement. Tool flow: resolve the symbol through `/api/companies`; show exactly what will be sent (type, company, headline, body, or for a dividend the company, amount, holders and total from a `preview: true` request); ask `Send this? (y/N)` for news and rumours; for a dividend require the company symbol to be typed; then send and print the result, or the server's refusal, and exit non-zero on failure. Generate `requestId` with `randomUUID()` once per run. No logic beyond this.
- [ ] Step 3: Full gate passes. Commit `feat: organizer command-line tools for news, rumours and dividends`.

---

### Task 7: Web feed state

**Files:** Create `store/feedStore.ts`, `store/feedStore.test.ts`; Modify `hooks/useSocket.ts`, `hooks/useSocket.test.tsx`, `lib/format.ts`, `lib/format.test.ts`.

**Interfaces — Produces:**
```ts
// store/feedStore.ts (createStore pattern as marketStore)
export interface FeedState { items: FeedItem[] | null;  // oldest first; null until feed:recent arrives
  unread: number; receipts: Record<string, number> }     // receipts: itemId -> amount received
export const feedStore; export const resetFeed: () => void;
export const setRecent: (items: FeedItem[]) => void;      // replaces items; does not change unread
export const addItem: (item: FeedItem) => void;           // ignores a known id; appends; unread += 1; keeps the latest 50
export const addReceipt: (receipt: DividendReceipt) => void;
export const markSeen: () => void;                        // unread = 0
// lib/format.ts
export const formatTime: (ms: number) => string;          // "09:05", 24-hour, viewer's time zone
```

- [ ] Step 1: Tests first: store functions as specified (a repeated item id changes nothing; `setRecent` after a reconnect does not inflate `unread`; 51st item drops the oldest; `resetFeed` empties); `formatTime` gives `09:05` and `21:30` for fixed timestamps under a fixed time zone; `useSocket` feeds the store from `feed:recent`, `feed:item`, `dividend:received` and resets it on unmount and when the account changes.
- [ ] Step 2: Implement. Commit `feat: feed state and time format for the participant screen`.

---

### Task 8: News card and news strip

**Files:** Create `components/NewsFeed/NewsFeed.tsx`, `.module.css`, `.test.tsx`; `components/NewsStrip/NewsStrip.tsx`, `.module.css`, `.test.tsx`; Modify `views/ParticipantView/ParticipantView.tsx` and its stylesheet and tests.

**Interfaces:**
- Consumes: `feedStore`, `marketStore` (companies, connected), `formatTime`, `formatMoney`, `Badge`, `Card`, `placeholder`, `spokenLoading` from `@trade-rush/ui`, `useStore`.
- Produces: `NewsFeed` props `{ items: FeedItem[] | null; companies: Company[] | null; receipts: Record<string, number>; unread: number; connected: boolean; onSeen: () => void }`; `NewsStrip` props `{ latest: FeedItem | null; unread: number; companies: Company[] | null; onOpen: () => void }`.

Follow the skills `ui-consistency:finding-patterns`, `frontend-design` and `ui-consistency:implementing` before styling, and keep to `CLAUDE.md` sections 5 and 6.

- [ ] Step 1: `NewsFeed` tests, then component. States: loading (`items === null`: placeholders in the final layout, one spoken "Loading"), empty (`No news yet. Announcements appear here the moment they are posted.`), populated, disconnected (existing `data-live` treatment and a "Not live" badge, as the other cards do). Items newest first; each shows a neutral type label (`News`, `Rumour — unconfirmed`, `Dividend`), the company symbol when there is one, the headline, the body, `formatTime(postedAt)`; a dividend shows `Paid ₹2.50 per share` and, when `receipts[item.id]` exists, `You received ₹40.00`. Text from the server renders as text (a test with `<b>x</b>` in a headline shows the tags literally). A new item flashes briefly unless reduced motion is on. Capped height with its own scroll on wide screens. A visually hidden polite live region announces each new item once without moving focus; it does not repeat on re-render. Calls `onSeen` when the card is at least half in view (IntersectionObserver; tests stub it).
- [ ] Step 2: `NewsStrip` tests, then component: one line with the latest headline (truncated, full text available to screen readers) and an unread count; renders nothing visible but keeps its space when there is no item (no layout shift); a button; `onOpen` on click.
- [ ] Step 3: Integrate in `ParticipantView`: the strip sits between the header and the floor at every width; the card sits below the company list in the left column on wide screens and between the company list and My shares on phones. `onOpen`: on a phone showing a company, close the detail first (reuse `useCompanyHistory`'s `close`), then scroll the card into view and move focus to its heading; on wide screens just scroll and focus. Add a view test for each path. Existing view tests keep passing.
- [ ] Step 4: Check at 360px and 1440px in a headless browser against a local stub (scratch files outside the repo): no overflow, no layout shift when the strip fills, heights even. Full web gate: `pnpm typecheck && pnpm lint && pnpm test && pnpm build`. Commit `feat: news card and news strip on the trading screen`.

---

### Task 9: Wrap-up and real-server check

**Files:** Modify `README.md`, `CHANGELOG.md`; Create `.superpowers/...` reports only (not committed).

- [ ] Step 1: README: organizer setup (`organizer:create`, passphrase of at least 12 characters), the three tools with example commands and `SERVER_URL`, "dividends need trading open", no undo, Render note (organizer login should not be used on a public address before login rate limiting). CHANGELOG: one Phase 5 entry. Commit `docs: phase 5 setup and changelog`.
- [ ] Step 2: `ui-consistency:verifying` and `ui-consistency:accessibility` on the News card and strip (a separate checker agent, not the implementer): contrast, keyboard reach, focus after `onOpen`, announcements, 44px targets, reduced motion, the 50 anti-patterns. Fix findings.
- [ ] Step 3: Real-server run (start commands as in `.superpowers/sdd/PHASE-4-PLAN/task-14-e2e-report.md` if present, otherwise README): two participants and an organizer from the CLI tools; news, a rumour, then a dividend while trading is open; both screens show each item at once, prices and books do not move on the rumour, cash goes up by exactly the expected amount; 50 sockets all receive an item in under 1 second; stop the server with SIGINT, start it again: feed and credited cash are all still there; a participant token and an admin token each fail where they must. Clean every row created afterwards, delete the `MarketState` row, keep the six companies. Write the report.
- [ ] Step 4: Final whole-branch review and one fix wave per `superpowers:subagent-driven-development`.
