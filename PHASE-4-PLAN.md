# Phase 4 Core Participant Frontend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Participants register, see the market and trade against the live engine from a laptop or phone.

**Architecture:** The server gains token auth, a one-way market opening switch and participant-safe payloads, all on the existing service and socket layers. The web app keeps realtime state in small external stores fed by one socket, read through hooks, with presentational components assembled by two views.

**Tech Stack:** Express, Socket.IO, Prisma, `jsonwebtoken`, Node `scrypt`; React, Vite, CSS modules, Vitest, Testing Library.

**Spec:** `PHASE-4-DESIGN.md`. Read it with this plan.

## Global Constraints

- Branch `phase-4-core-participant-frontend`. Conventional commits. No push and no merge from a task.
- `apps/server/.env` points at the Supabase database. Never accept a Prisma "reset" prompt. Ask the project owner before applying a migration or running the seed against it.
- `domain/` has no I/O. Only `services/` calls both `domain/` and `db/`.
- `STARTING_CASH = 80000`, `STARTER_SHARES = 20`, `STARTING_VALUE = 100000`, `PIN_LENGTH = 6`, team name 2 to 24 characters after trimming, token life `4h`.
- Tokens only from `apps/web/src/styles/tokens.css`: no hex values or inline styles elsewhere (a computed depth-bar width via a CSS variable is the one exception).
- Type sizes 32, 20, 16, 14px. Spacing 8, 16, 24, 32, 48px. Font IBM Plex Sans, bundled, `font-variant-numeric: tabular-nums`.
- `--accent` is for primary actions, selection and focus. `--gain` and `--loss` are for gains and losses only. Buy and Sell controls use neither.
- Money shows as `₹1,00,000.00`. Every change shows a sign, a color and a unit.
- Sentence case, no all-caps labels. Every component handles loading, empty, error and populated, and has its own folder, stylesheet and test.
- Wide layout from 900px, phone layout below.
- Server tests use the real database through `apps/server/src/tests/fixtures.ts`. They must not change the `MarketState` row.

## Review Focus

1. An order confirmed while offline must not be sent later on reconnect (Task 7).
2. A double tap on the confirm button places one order (Task 10).
3. Offers change while the confirm dialog is open: its figures follow (Task 10).
4. A server restart keeps accounts registered after boot, with their average prices (Task 4).
5. Quantity or price of `""`, `0`, `1.5`, `1e9`, `100.005` cannot reach review, and says why (Task 10).

## File Structure

New folders beyond `CLAUDE.md` section 2: `apps/server/src/scripts/` (organizer commands), `apps/web/src/views/LoginView/`.

```
packages/shared/src/      types.ts, constants.ts           wire types and shared limits
packages/ui/src/          Button, Badge, Card, TextField, index.ts
apps/server/src/
  domain/engine/          rejection.ts                     participant-readable errors
  domain/market/          stocks.ts                        the six companies
  services/               authService.ts, marketService.ts
  db/repositories/        marketRepo.ts, userRepo.ts
  api/                    app.ts, routes/{auth,companies}.ts
  scripts/                seed.ts, openMarket.ts, resetPin.ts
apps/web/src/
  styles/tokens.css
  lib/                    format.ts, calc.ts, apiClient.ts, socketClient.ts
  store/                  createStore.ts, sessionStore.ts, marketStore.ts
  hooks/                  useSocket.ts, useOrderBook.ts, usePortfolio.ts, useCountUp.ts, useFlash.ts
  components/<Name>/      PortfolioHeader, CompanyList, PriceLadder, OrderTicket, ConfirmOrder, Holdings, OpenOrders
  views/                  LoginView/, ParticipantView/
  router.tsx
```

---

### Task 1: Schema, trade order, shared limits

**Files:** Modify `apps/server/prisma/schema.prisma`, `apps/server/src/db/repositories/tradeRepo.ts`, `apps/server/src/config/constants.ts`, `apps/server/src/tests/fixtures.ts`, `apps/server/package.json`, `packages/shared/src/constants.ts`, `packages/shared/src/types.ts`. Create one migration. Test `apps/server/src/tests/services/orderService.test.ts`.

**Interfaces — Produces:**
- Shared constants: the five in Global Constraints, `TEAM_NAME_MIN = 2`, `TEAM_NAME_MAX = 24`, and `MAX_ORDER_QUANTITY`, `MAX_ORDER_PRICE` (moved from server, re-exported there).
- Shared types: `type Risk = "low" | "medium" | "high"`; `interface Company { id: string; symbol: string; name: string; sector: string; risk: Risk; profile: string; openingPrice: number }`.
- Prisma: `Stock.sector String`, `Stock.risk Risk` (new enum), `Stock.profile String`, `Stock.openingPrice Decimal(14,2)`; `Position.averageCost Decimal(14,4) @default(0)`; `Trade.seq Int @default(autoincrement())` with `@@index([stockId, seq])`; `model MarketState { id Int @id @default(1); tradingOpen Boolean @default(false) }`.

- [ ] **Step 1: Failing test** in `orderService.test.ts`:

```ts
it("restores the fills of one sweeping order in match order", async () => {
  const { orders, order, entities, stockId } = await setup();
  for (const price of [100, 101, 102, 103]) await orders.submitOrder(order("bob", "sell", 1, price));
  await orders.submitOrder(order("alice", "buy", 4));

  const restarted = new OrderService(entities);
  await restarted.rehydrate(stockId);

  expect(restarted.recentTrades(stockId).map((trade) => trade.price)).toEqual([100, 101, 102, 103]);
});
```

- [ ] **Step 2:** `pnpm --filter @trade-rush/server test` — expect this test to FAIL (order by id). It can pass by chance; run twice.
- [ ] **Step 3:** Change the schema. Run `pnpm --filter @trade-rush/server exec prisma migrate dev --create-only --name phase4`, append `ALTER TABLE "MarketState" ENABLE ROW LEVEL SECURITY;`, check that `Stock` has no rows, then `db:deploy` and `db:generate`.
- [ ] **Step 4:** `findRecent` orders by `{ seq: "desc" }`. Fixtures create stocks with `sector: "Test"`, `risk: "low"`, `profile: "Test stock"`, `openingPrice: 100`.
- [ ] **Step 5:** `@trade-rush/shared` ships TypeScript source, so a server that imports its values cannot run from `dist`. Set server `"start": "tsx src/index.ts"` and move `tsx` to `dependencies`.
- [ ] **Step 6:** `pnpm typecheck && pnpm test` — PASS. Commit `feat: phase 4 schema, trade sequence and shared limits`.

### Task 2: Average price paid and readable rejections

**Files:** Modify `domain/entities/entity.ts`, `domain/entities/entity.test.ts`, `domain/engine/matcher.ts`, `services/entityService.ts`, `services/orderService.ts`, `db/repositories/entityRepo.ts`, `ws/handlers/orders.ts`, `packages/shared/src/types.ts`, `tests/fixtures.ts`. Create `domain/engine/rejection.ts`.

**Interfaces — Produces:**
- `Portfolio.averageCost: Record<string, number>` (stockId to rupees, 4 decimals; 0 when nothing is held).
- `class OrderRejected extends Error` — the only errors whose message reaches a participant. Any other error acks `"Your order could not be placed. Try again."` and is logged.

- [ ] **Step 1: Failing tests** in `entity.test.ts`:

```ts
it("averages the price paid across buys and keeps it on a sell", () => {
  const buyer = { ...createEntity("b", 10_000), holdings: { s: 20 }, averageCost: { s: 100 } };
  const seller = { ...createEntity("a", 0), holdings: { s: 100 }, averageCost: { s: 90 } };

  const bought = settleTrade(buyer, seller, { stockId: "s", price: 130, quantity: 10 });
  expect(bought.buyer.averageCost.s).toBe(110);
  expect(bought.seller.averageCost.s).toBe(90);
});

it("clears the average when the last share is sold", () => {
  const seller = { ...createEntity("a", 0), holdings: { s: 5 }, averageCost: { s: 90 } };
  const result = settleTrade(createEntity("b", 1000), seller, { stockId: "s", price: 100, quantity: 5 });
  expect(result.seller.averageCost.s).toBe(0);
});
```

- [ ] **Step 2:** Run server tests — FAIL.
- [ ] **Step 3:** Implement in `applyFill`; `toDomainEntity` and `buildSave` read and write `Position.averageCost`.
- [ ] **Step 4:** Throw `OrderRejected` for every participant-caused failure, with these messages and no ids. Existing tests match "cannot sell", "cannot afford", "No open order".
  - `You cannot sell {n} shares: you have {free} free.`
  - `You cannot afford this order: ₹{needed} needed, ₹{free} free.`
  - `Enter a whole number of shares from 1 to 10,00,000.`
  - `Enter a price above ₹0, with at most two decimals.`
  - `No open order to cancel.`
  - The handler's `Malformed order request.` stays.
- [ ] **Step 5:** Add to `orderService.test.ts`: `await expect(orders.submitOrder(order("alice","sell",1,100))).rejects.toThrow(OrderRejected)`.
- [ ] **Step 6:** Tests PASS. Commit `feat: track average price paid and use readable rejections`.

### Task 3: Market opening switch

**Files:** Create `db/repositories/marketRepo.ts`, `services/marketService.ts`, `tests/services/marketService.test.ts`, `scripts/openMarket.ts`. Modify `services/orderService.ts`, `tests/fixtures.ts`, `tests/services/orderService.test.ts`, `apps/server/package.json` (`"market:open": "tsx src/scripts/openMarket.ts"`).

**Interfaces — Produces:**
- `marketRepo.readTradingOpen(): Promise<boolean>` (false when no row), `marketRepo.openTrading(): Promise<void>` (upsert to true; nothing sets false).
- `class MarketService { constructor(read: () => Promise<boolean>); get isOpen(): boolean; refresh(): Promise<boolean>; watch(onOpen: () => void, intervalMs?: number): () => void }` — default 2000ms, stops polling once open, a failed read is logged and retried.
- `new OrderService(entities, isTradingOpen: () => boolean)`. Fixtures take an optional `isTradingOpen`, default `() => true`.

- [ ] **Step 1: Failing tests**

```ts
// orderService.test.ts
it("refuses orders until the market opens", async () => {
  let open = false;
  const { orders, order, stockId } = await setup(() => open);
  await expect(orders.submitOrder(order("bob", "sell", 1, 100))).rejects.toThrow("Trading has not started yet.");
  expect(orders.getBook(stockId).asks).toHaveLength(0);
  open = true;
  await orders.submitOrder(order("bob", "sell", 1, 100));
  expect(orders.getBook(stockId).asks).toHaveLength(1);
});

// marketService.test.ts (fake timers)
it("announces the opening once, then stops polling", async () => {
  const read = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("down")).mockResolvedValue(true);
  const onOpen = vi.fn();
  new MarketService(read).watch(onOpen, 10);
  await vi.advanceTimersByTimeAsync(100);
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(3);
});
```

- [ ] **Step 2:** FAIL. **Step 3:** Implement; the gate is the first check in `OrderService.execute`. The script calls `openTrading()` and prints `Market open. Registration closed.`
- [ ] **Step 4:** PASS. Commit `feat: gate orders on a one-way market opening switch`.

### Task 4: Companies, accounts and HTTP API

**Files:** Create `domain/market/stocks.ts`, `db/repositories/userRepo.ts`, `services/authService.ts`, `api/app.ts`, `api/routes/auth.ts`, `api/routes/companies.ts`, `scripts/seed.ts`, `scripts/resetPin.ts`, `tests/services/authService.test.ts`. Modify `db/repositories/stockRepo.ts`, `config/env.ts`, `package.json` (add `jsonwebtoken@9.0.2`, `cors@2.8.5`, types; scripts `db:seed`, `team:reset-pin`), `packages/shared/src/types.ts`.

**Interfaces — Produces:**
- Shared: `type Role = "participant" | "bank" | "regulator" | "bigscreen" | "admin"`; `AuthRequest { teamName: string; pin: string }`; `Session { token: string; teamName: string; role: Role }`; `NameStatus { taken: boolean; registrationOpen: boolean }`; `TokenClaims { entityId: string; role: Role; teamName: string }`.
- `signToken(claims: TokenClaims, secret: string): string`, `verifyToken(token: string, secret: string): TokenClaims` (HS256, `4h`).
- `class AuthService { constructor(deps: { entities: EntityService; secret: string; isRegistrationOpen: () => Promise<boolean>; listCompanies: () => Promise<Company[]> }); register(r: AuthRequest): Promise<Session>; login(r: AuthRequest): Promise<Session>; nameStatus(teamName: string): Promise<NameStatus>; resetPin(teamName: string, pin: string): Promise<void> }`
- `class AuthError extends Error { status: 400 | 401 | 403 | 409 | 503 }`
- `createApp(deps: { auth: AuthService; verifyToken: (t: string) => TokenClaims; listCompanies: () => Promise<Company[]>; corsOrigin: string }): Express`
- HTTP: `POST /api/auth/register` 201, `POST /api/auth/login` 200, `GET /api/auth/name-status?teamName=` 200, `GET /api/companies` 200 with `Authorization: Bearer`. Errors are `{ error: string }`.

| Case | Status | Message |
| --- | --- | --- |
| bad name or PIN shape | 400 | `Use a name of 2 to 24 characters and a 6-digit PIN.` |
| name taken, including a unique-constraint race | 409 | `This name is taken. Enter its PIN to log in, or choose another name.` |
| registration closed | 403 | `Registration is closed.` |
| login: wrong PIN or unknown name | 401 | `Wrong team name or PIN.` |
| no companies seeded | 503 | `The market is not set up yet.` |
| bad token | 401 | `Please log in again.` |

- [ ] **Step 1: Failing tests** in `authService.test.ts` (unique names per run, `listCompanies` returns the fixture stock, delete created users in `afterEach`):

```ts
it("creates a funded entity that is usable at once", async () => {
  const session = await auth.register({ teamName: `  ${name} `, pin: "123456" });
  const { entityId } = verifyToken(session.token, SECRET);
  expect(entities.get(entityId)).toMatchObject({
    cash: 80000, holdings: { [stockId]: 20 }, averageCost: { [stockId]: 100 },
  });
});

it("treats names as equal ignoring case and outer spaces, even when simultaneous", async () => {
  const results = await Promise.allSettled([
    auth.register({ teamName: name, pin: "123456" }),
    auth.register({ teamName: ` ${name.toUpperCase()}`, pin: "654321" }),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
});

it("refuses registration once trading opens but still logs in", async () => {
  await auth.register({ teamName: name, pin: "123456" });
  open = false;
  await expect(auth.register({ teamName: `${name}2`, pin: "123456" })).rejects.toMatchObject({ status: 403 });
  await expect(auth.login({ teamName: name, pin: "123456" })).resolves.toMatchObject({ role: "participant" });
  await expect(auth.login({ teamName: name, pin: "000000" })).rejects.toMatchObject({ status: 401 });
});

it("survives a restart", async () => {
  const { token } = await auth.register({ teamName: name, pin: "123456" });
  const { entityId } = verifyToken(token, SECRET);
  const reloaded = (await entityRepo.loadAll()).find((e) => e.id === entityId);
  expect(reloaded).toEqual(entities.get(entityId));
});

it("rejects a tampered token", () => {
  expect(() => verifyToken(signToken(claims, "other"), SECRET)).toThrow();
});
```

(Here `open` is the variable behind `isRegistrationOpen`.)

- [ ] **Step 2:** FAIL. **Step 3:** Implement. `User.teamCode` stores `teamName.trim().toLowerCase()`, `Entity.name` the trimmed name. PIN hash is `salt:hash` hex from `scrypt`, compared with `timingSafeEqual`. Entity, positions and user are one nested create, then `entities.hydrate`.
- [ ] **Step 4:** `env.jwtSecret` is required; in production reject `change-me`. Seed inserts the six rows from the spec's table (exact values) and exits without writing if any listed symbol exists. `team:reset-pin <name> <pin>`.
- [ ] **Step 5:** PASS, typecheck. Commit `feat: accounts, login and company API`.

### Task 5: Socket identity and participant payloads

**Files:** Modify `ws/index.ts`, `realtime/broadcast.ts`, `services/orderService.ts`, `index.ts`, `packages/shared/src/types.ts`, `tests/ws/realtime.test.ts`.

**Interfaces — Produces:**
- `PriceLevel { price: number; quantity: number }`; `BookSnapshot { stockId: string; bids: PriceLevel[]; asks: PriceLevel[] }` (best price first, quantity is unfilled shares).
- `PortfolioSnapshot extends Portfolio { availableCash: number; availableHoldings: Record<string, number> }`.
- Events: `"book:update": (BookSnapshot)`, `"portfolio:update": (PortfolioSnapshot)`, new `"market:status": ({ tradingOpen: boolean })` sent on connect and broadcast on opening.
- `OrderService.snapshot(stockId): BookSnapshot`, `OrderService.portfolio(entityId): PortfolioSnapshot`.
- `WsDeps` adds `verifyToken` and `market: { readonly isOpen: boolean }`. Handshake is `auth: { token }`; failure is `connect_error` with message `unauthorized`.

- [ ] **Step 1: Failing tests** in `realtime.test.ts`: `join` signs a token instead of claiming `entityId`. Add:

```ts
it("rejects a claimed identity without a token", async () => {
  const socket = ioClient(url, { auth: { entityId: market!.ids.alice, role: "participant" }, forceNew: true });
  sockets.push(socket);
  expect((await next<Error>(socket, "connect_error")).message).toBe("unauthorized");
});

it("shows offers as price totals with no owner", async () => {
  // after bob rests two 1-share asks at 150
  expect(book.asks).toContainEqual({ price: 150, quantity: 2 });
  expect(JSON.stringify(book)).not.toContain(market!.ids.bob);
});

it("reports cash not committed to open orders", async () => {
  // alice rests a buy of 2 at 10 with cash C
  expect(portfolio.availableCash).toBe(portfolio.cash - 20);
});
```

- [ ] **Step 2:** FAIL. **Step 3:** Implement. `stock:unsubscribe` ignores non-strings. `index.ts` wires `createApp`, `AuthService`, `MarketService` (`refresh` on boot, then `watch` broadcasting `market:status`).
- [ ] **Step 4:** `pnpm test && pnpm build && pnpm --filter @trade-rush/server start` — boots and `/health` returns `{"status":"ok"}`.
- [ ] **Step 5:** Commit `feat: token socket auth and participant-safe payloads`.

### Task 6: Design tokens, UI controls, formatting and calculations

**Files:** Create `packages/ui/{package.json,tsconfig.json}`, `packages/ui/src/{Button,Badge,Card,TextField}.tsx` with `.module.css`, `index.ts`, `css.d.ts`; `apps/web/src/styles/tokens.css`, `lib/format.ts`, `lib/calc.ts`, their tests, `apps/web/vitest.config.ts`, `src/test/setup.ts`. Modify `styles/global.css`, `main.tsx`, `apps/web/package.json` (add `@trade-rush/ui`, `@fontsource/ibm-plex-sans@5.1.1`; dev `vitest@2.1.8`, `jsdom@25.0.1`, `@testing-library/react@16.1.0`, `@testing-library/dom@10.4.0`, `@testing-library/user-event@14.5.2`, `@testing-library/jest-dom@6.6.3`; `"test": "vitest run"`).

**Interfaces — Produces:**
- `<Button variant="primary" | "secondary" pending?: boolean>` (pending disables and sets `aria-busy`), `<Badge tone="neutral" | "warn">`, `<Card title?: string>`, `<TextField label error? hint?>` plus native input props.
- `formatMoney(n)`, `formatSignedMoney(n)`, `formatSignedPercent(fraction)`, `formatShares(n)`.
- `portfolioValue(p: Portfolio, prices: Record<string, number>): number`; `changeFrom(now, before): number` (fraction); `withoutOwn(levels: PriceLevel[], own: Order[], side: OrderSide): PriceLevel[]` (`side` is the side of the own orders sitting in those levels); `estimateFill(levels: PriceLevel[], quantity): { filled: number; total: number }`.

- [ ] **Step 1: Failing tests**

```ts
expect(formatMoney(100000)).toBe("₹1,00,000.00");
expect(formatSignedMoney(-200)).toBe("-₹200.00");
expect(formatSignedPercent(0.1)).toBe("+10.00%");
expect(portfolioValue({ id: "e", cash: 80000, debt: 0, holdings: { a: 20 }, averageCost: { a: 200 } }, { a: 210 })).toBe(84200);
expect(estimateFill([{ price: 100, quantity: 2 }, { price: 110, quantity: 5 }], 4)).toEqual({ filled: 4, total: 420 });
expect(estimateFill([], 4)).toEqual({ filled: 0, total: 0 });
expect(withoutOwn([{ price: 100, quantity: 3 }], [ownSell(100, 3)], "sell")).toEqual([]);
```

- [ ] **Step 2:** FAIL. **Step 3:** Implement; tokens exactly as in the spec table. Controls share one padding, radius, hover, focus-visible, active and disabled definition; scrollbars are styled.
- [ ] **Step 4:** PASS; check `₹` renders in the bundled font in the browser. Commit `feat: design tokens, shared controls and market math`.

### Task 7: Client data layer

**Files:** Create `lib/apiClient.ts`, `store/{createStore,sessionStore,marketStore}.ts`, `hooks/{useSocket,useOrderBook,usePortfolio}.ts`, tests for `marketStore` and `socketClient`. Replace `lib/socketClient.ts`. Delete `SOCKET_EVENTS` and `EchoPayload` from shared.

**Interfaces — Produces:**
- `apiClient`: `register(r)`, `login(r)`, `nameStatus(name)`, `companies(token)`; throws `ApiError { status: number; message: string }`, status 0 and `Cannot reach the server. Check your connection.` when the request fails.
- `createStore<T>(initial: T): { get(): T; set(update: (s: T) => T): void; subscribe(fn: () => void): () => void }`
- `sessionStore` holds `Session | null`, persisted to `localStorage` key `trade-rush.session`.
- `marketStore` state: `{ connected: boolean; tradingOpen: boolean | null; companies: Company[] | null; error: string | null; portfolio: PortfolioSnapshot | null; openOrders: Order[] | null; books: Record<string, BookSnapshot>; trades: Record<string, Trade[]> }`
- `createMarketSocket(token): MarketClient`; `submitOrder(socket, payload): Promise<OrderResult>`, `cancelOrder(socket, payload): Promise<OrderResult>`, where `type OrderResult = { ok: true; order: Order } | { ok: false; error: string }`.
- `useSocket(token)` returns `{ submit, cancel }`, subscribes to every company on each connect, logs out on `unauthorized`. `useOrderBook(stockId)` returns `{ book: BookSnapshot | null; lastPrice: number }`. `usePortfolio()` returns `{ portfolio, openOrders, value: number | null }`.

- [ ] **Step 1: Failing tests**

```ts
it("refuses an order while offline instead of queueing it", async () => {
  const emit = vi.fn();
  const result = await submitOrder({ connected: false, timeout: () => ({ emitWithAck: emit }) } as never, payload);
  expect(result).toEqual({ ok: false, error: "You are offline. Nothing was sent." });
  expect(emit).not.toHaveBeenCalled();
});

it("warns to check open orders when no reply arrives", async () => {
  const socket = { connected: true, timeout: () => ({ emitWithAck: () => Promise.reject(new Error("timeout")) }) };
  expect(await submitOrder(socket as never, payload)).toEqual({
    ok: false, error: "No reply from the server. Check your open orders before trying again.",
  });
});

it("does not repeat a trade already in the snapshot", () => {
  applyRecentTrades("a", [t1]);
  applyTrade(t1);
  applyTrade(t2);
  expect(marketStore.get().trades.a).toEqual([t1, t2]);
});
```

- [ ] **Step 2:** FAIL. **Step 3:** Implement; 10s ack timeout. Last price is the final trade's price, else `openingPrice`. Disconnect sets `connected: false` and keeps data.
- [ ] **Step 4:** PASS. Commit `feat: client stores, socket and hooks`.

### Task 8: Register or log in page

**Files:** Create `views/LoginView/{LoginView.tsx,LoginView.module.css,LoginView.test.tsx}`, `router.tsx`. Modify `App.tsx`.

**Interfaces — Consumes:** `apiClient`, `sessionStore`, `Button`, `TextField`, `Card`.

**Checklist (re-read before writing):**
- Left-aligned form on `--bg-base`, one card, product name and one plain line on what happens.
- Name status checked 400ms after typing stops; a late reply for an old name is ignored.
- Free name: fields `Team name`, `PIN`, `PIN again`, button `Create team`. Taken name: `Team name`, `PIN`, button `Log in`, and the 409 message as a hint.
- States: idle, checking, taken, wrong PIN, `Registration is closed.`, server unreachable, pending button.
- PIN inputs are `type="password"`, `inputMode="numeric"`, 6 digits. No placeholder that repeats its label.

- [ ] **Step 1: Failing tests:** the button reads `Create team` for a free name and `Log in` for a taken one; mismatched PINs show `The PINs do not match.` and call nothing; a 401 shows `Wrong team name or PIN.`; success stores the session; free name with `registrationOpen: false` shows `Registration is closed.` with the button disabled.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. Commit `feat: register and log in page`.
- [ ] **Step 5:** Report the page ready for the UI check; fix what it reports; report `done` or `parked — <why>`.

### Task 9: Header, company list and price ladder

**Files:** Create `components/{PortfolioHeader,CompanyList,PriceLadder}/`, `hooks/{useCountUp,useFlash}.ts`.

**Interfaces — Produces:**
- `<PortfolioHeader teamName value: number | null cashFree: number | null connected onLogout />`
- `<CompanyList rows: (Company & { lastPrice: number })[] | null error: string | null selectedId: string | null onSelect(id) />`
- `<PriceLadder book: BookSnapshot | null lastPrice: number live: boolean />`

**Checklist (re-read before writing):**
- Header: team name, portfolio value (32px) with signed change from `₹1,00,000`, free cash, connection badge (`Live` or `Reconnecting`, warn tone).
- List: name, sector, last price, signed change from opening price; selected row marked with accent and `aria-current`; rows are buttons.
- Ladder: sell offers above (best nearest the middle), last price, buy offers below; columns price and shares, right-aligned; depth bar width relative to the largest level; at most 8 levels a side. Empty side: `No sell offers yet.` / `No buy offers yet.`
- Loading placeholders keep the final layout. Not live: figures dimmed and labelled `Not live`.
- Flash on price change and count up on value, both off under `prefers-reduced-motion`.
- Gain and loss colors only on changes.

- [ ] **Step 1: Failing tests:** header with `value 101000` shows `₹1,01,000.00` and `+1.00%`; `value null` shows a placeholder; list handles `null`, error, and calls `onSelect` with the id; ladder orders asks `[110, 100]` top to bottom for input `[100, 110]` and shows both empty messages.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. Commit `feat: portfolio header, company list and price ladder`.
- [ ] **Step 5:** Report ready for the UI check; fix; report status.

### Task 10: Order ticket and confirm step

**Files:** Create `components/{OrderTicket,ConfirmOrder}/`.

**Interfaces — Consumes:** `withoutOwn`, `estimateFill`, `OrderResult`.
**Produces:**
- `<OrderTicket company book ownOrders: Order[] portfolio: PortfolioSnapshot | null tradingOpen: boolean | null connected onReview(draft: SubmitOrderPayload) />`
- `<ConfirmOrder draft company book ownOrders portfolio connected onSubmit(draft): Promise<OrderResult> onClose />`

**Checklist (re-read before writing):**
- Ticket: Buy or Sell, Market or Limit (each with the spec's one-line explanation), shares, price (limit only), `Review order`. Shows free cash or free shares.
- Disabled states say why: `Trading has not started yet.`, offline, no offers for market (`No sell offers yet. Place a limit order to be first.`), invalid input.
- Confirm is a focus-trapped `<dialog>`; Escape closes unless sending. Buy: total, cash left, `A 10% price move changes this by ±₹X`. Sell: money received, signed profit or loss against average price paid. Market figures say `about` and follow the live book.
- Results: `Filled`, `Partly filled`, `Waiting in the market`, `Nothing filled`, or the error. Partly filled market: `Bought {f} of {q}. The rest was cancelled.` Rejections and results use the same verbs as the button (`Buy`/`Sell`).

- [ ] **Step 1: Failing tests**

```ts
it.each(["", "0", "1.5", "1e9"])("blocks %j shares with a reason", ...);   // Review order disabled, message visible
it("blocks a price with three decimals", ...);                             // "100.005"
it("disables ordering before the market opens", ...);                      // "Trading has not started yet."
it("sends one order for a double click", async () => {
  const onSubmit = vi.fn(() => new Promise<OrderResult>(() => {}));
  await user.dblClick(screen.getByRole("button", { name: /^buy/i }));
  expect(onSubmit).toHaveBeenCalledTimes(1);
});
it("updates the estimate when offers change", ...);    // 2 shares at 100 shows ₹200.00; rerender with ask 110 shows ₹220.00
it("shows profit against average price on a sell", ...); // avg 90, sell 2 at limit 100 shows +₹20.00
```

- [ ] **Step 2:** FAIL. **Step 3:** Implement; guard the double click with a ref, not only state. **Step 4:** PASS. Commit `feat: order ticket and confirm step`.
- [ ] **Step 5:** Report ready for the UI check; fix; report status.

### Task 11: Holdings, open orders and the trading page

**Files:** Create `components/{Holdings,OpenOrders}/`, `views/ParticipantView/{ParticipantView.tsx,ParticipantView.module.css,ParticipantView.test.tsx}`.

**Interfaces — Produces:**
- `<Holdings rows: { stockId: string; name: string; quantity: number; averageCost: number; value: number; gain: number }[] | null />`
- `<OpenOrders orders: Order[] | null companies: Company[] connected onCancel(order): Promise<OrderResult> />`

**Checklist (re-read before writing):**
- Wide: header; companies, selected company with ladder, ticket in three columns; holdings and open orders below. First company selected by default.
- Below 900px: header, list, holdings, open orders; tapping a company shows its ladder and ticket with a back button.
- Tables: numeric columns right-aligned. Empty: `You hold no shares.`, `No open orders.` Cancel has a pending state and shows its error in the row.
- Disconnected banner (warn tone): `Connection lost. Prices are not live. Reconnecting.` Companies load failure offers `Try again`.
- Realtime values come from hooks, never copied into local state.

- [ ] **Step 1: Failing tests:** holdings row shows signed gain and both empty and loading states; cancel is called once and shows a returned error; page with `connected: false` shows the banner and a disabled ticket; selecting a company changes the ladder heading.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. Commit `feat: participant trading page`.
- [ ] **Step 5:** Report ready for the UI check; fix; report status.

### Task 12: Verify and hand to audit

- [ ] **Step 1:** `pnpm typecheck && pnpm lint && pnpm test && pnpm build` — all PASS.
- [ ] **Step 2:** Run `ui-consistency:verifying` on both pages and `ui-consistency:accessibility` (contrast, keyboard reach, focus order). Check the `CLAUDE.md` section 6 list. Fix findings.
- [ ] **Step 3:** With the owner's agreement on the database: `db:seed`, `pnpm dev`, register two people in two browsers; confirm an order is refused; `market:open`; trade; both screens update; drop one connection and recover; repeat on a phone (set `VITE_SERVER_URL` and `CORS_ORIGIN` to the LAN address). Take screenshots at wide and phone widths.
- [ ] **Step 4:** Update `README.md` (seed, `market:open`, `team:reset-pin`, reset note: set `MarketState.tradingOpen` to false by hand only on a test database) and one `CHANGELOG.md` entry.
- [ ] **Step 5:** The project owner places trades (the phase's verify step).
- [ ] **Step 6:** Commit `docs: phase 4 setup and changelog`, then `mark_ready_for_audit(4)` for Gemini.
