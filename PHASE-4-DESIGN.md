# Phase 4 design: core participant frontend

Status: reviewed by the project owner, changes applied. Items marked **(builder's call)** were not discussed and can be changed.

## Intent

Participants register themselves with a team name and a PIN they choose, see their money and the six
companies at a glance, and trade against the live engine. The event runs once, so every screen must
handle its loading, empty, error and disconnected states.

One registration is one person. Participants start solo, each with their own entity and cash
balance. The "team name" is the display name a participant picks for their entity, not a group
sharing a login. Merging into entities of up to 4 or 5 people happens mid-game, in a later phase.

The phase is done when a real person trades against the live engine.

## Goals

- Self-service registration (team name and a PIN the team sets itself) that issues a signed token.
  The server stops trusting a claimed `entityId` or role.
- One trading screen for the participant, usable on a laptop and on a phone.
- Market and limit orders, a confirm step before each order, and cancelling of open orders.
- The design token set and the shared `packages/ui` controls.
- Seeded companies. Participant accounts are not seeded. They are created live, at registration,
  since headcount is not fixed in advance.

## Not in this phase

Tutorial mode, news, rumours, dividends, charts, margin, short selling, circuit breakers, mergers,
organizer panels, big screen, round control, login rate limiting, and deployment. Round control means
rounds, breaks, pausing and the closing bell. The single market opening switch below is in scope.

## Anti-goals

- A screen that could pass for a generic admin dashboard.
- Trading jargon with no explanation.
- A click with no visible pending state and result.
- Any participant being able to see who placed another order.

## Approaches

| Layout | Trade-off |
| --- | --- |
| **A. One trading screen (chosen)** | Prices stay visible while ordering. Needs a separate phone arrangement. |
| B. Three tabs | Easiest on small screens, but the market is out of sight while ordering. |
| C. Company cards with a pop-up ticket | Friendliest, but hides the offers and looks generic. |

For the first shares, the choice was **starter shares**, over an opening sale by a house account and
over market-maker volunteers.

## Starting position

Each participant starts with ₹80,000 cash and ₹20,000 in shares: 20 shares of each company.

| Company | Symbol (builder's call) | Sector | Risk | Opening price | One-line profile (builder's call) |
| --- | --- | --- | --- | --- | --- |
| Nexora | NEXO | Technology | High | ₹200 | Builds cloud software for businesses. |
| Apex | APEX | Banking | Medium | ₹180 | Lends to households and small firms. |
| Solstice | SOLS | Energy | High | ₹150 | Runs solar and wind farms. |
| Medivanta | MEDI | Healthcare | Low | ₹220 | Runs hospitals and testing labs. |
| Volt | VOLT | Automotive | Medium | ₹160 | Makes electric scooters and cars. |
| Crest | CRST | Real Estate | Low | ₹90 | Builds and rents offices and homes. |

A seed command creates only the six companies, once, before the event, and does nothing if they
already exist. Turnout is not a fixed number (30 to 50, known only as people walk in), so each team
registers itself on arrival. Only PIN hashes are stored.

### Market opening

One stored boolean, `tradingOpen`, false by default, controls both registration and trading:

| `tradingOpen` | Registration | Placing orders |
| --- | --- | --- |
| false | accepted | refused |
| true | refused | accepted |

This stops an early arrival from trading before everyone has joined. It is not a round state
machine: Phase 9 replaces the boolean with real round states. The existing `Round` table is not used.

- An organizer command sets it to true. The command only opens: there is no command to set it back,
  because that would reopen registration on a live market **(builder's call)**.
- It is stored in the database, so a server restart does not close the market.
- The server enforces it where orders are accepted, not only on screen. It notices the command
  within a few seconds, without a restart, and tells connected clients.

## Screens

### Register or log in

One screen with two modes, told apart by whether the team name is already taken.

- First arrival: a team name (checked as you type) and a PIN the team sets. Submitting creates the
  entity with its starting capital.
- Returning: the same team name and PIN log back in. There is no code to lose.

States: idle, checking, name taken, wrong PIN, registration closed, server unreachable. A rejected
or expired token returns here.

Guards against lockouts and accidental duplicates **(builder's call)**:

- Names match ignoring letter case and surrounding spaces.
- The PIN is 6 digits, entered twice when registering.
- The button says what will happen: "Create team" or "Log in".
- A taken name reads: "This name is taken. Enter its PIN to log in, or choose another name."
- An organizer command resets a forgotten PIN.

### Trading screen, wide

```
Team name        Portfolio value  (change since start)      Cash free      Connection
-------------------------------------------------------------------------------------
Companies          | Selected company                     | Order ticket
name, price,       | name, sector, risk, one-line profile | Buy or Sell
change since open  |                                      | Market or Limit
                   |        sell offers                   | Shares, price
                   |        ---- last price ----          | Review order
                   |        buy offers                    |
-------------------------------------------------------------------------------------
My shares: shares, average price paid, value now, gain or loss
Open orders: company, side, price, filled of total, Cancel
```

### Trading screen, phone (below 900px)

The header, then the company list, then "My shares" and "Open orders". Tapping a company opens its
offers and order ticket, with a back button.

### Order ticket and confirm step

- Each order type has a one-line explanation. Market: "Trades now at the best offers." Limit:
  "Waits until someone accepts your price."
- Confirm for a buy: total cost, cash left, and what a 10% price move would gain or lose
  **(builder's call)**.
- Confirm for a sell: money received, and profit or loss against the average price paid.
- A market order's figures are estimates from the visible offers, excluding the participant's own,
  and say "about".
- With no offers to match, the market option is disabled and the ticket suggests a limit order.
- After sending: pending, then "filled", "partly filled", "waiting in the market", "nothing filled"
  or the rejection reason. A partly filled market order says the rest was cancelled.

### Other states

- Market not open yet: the screen shows prices and holdings, the order ticket is disabled and says
  "Trading has not started yet." It enables itself when the market opens.
- Loading: placeholders in the final layout.
- Empty: "No sell offers yet. Place a limit order to be first." and equivalents.
- Disconnected: a visible banner, ordering disabled, prices marked as not live. On reconnect the
  client resubscribes and the banner clears.

## Look

The look follows `CLAUDE.md` section 5: a live trading floor, explained in plain words.

| Token | Value | Use |
| --- | --- | --- |
| `--bg-base` | `#12161C` | page |
| `--bg-raised` | `#1B212B` | panels |
| `--text-high` | `#E8ECF2` | main text |
| `--text-muted` | `#9AA6B8` | captions |
| `--accent` | `#8FB4FF` | primary actions, selection, focus |
| `--gain` | `#3FBF7F` | gains only |
| `--loss` | `#F0616D` | losses only |
| `--warn` | `#E8A93A` | disconnection and alerts |

- Type: IBM Plex Sans, bundled with the app so venue wifi cannot break it, with tabular figures.
  Sizes 32, 20, 16 and 14px. The rupee sign must be checked in the bundled font.
- Spacing: 8, 16, 24, 32, 48px.
- The one distinctive element is the **price ladder**: sell offers above, buy offers below, last
  price between them, with depth bars. Everything else stays quiet.
- Motion: a short flash on a price tick and a count up or down on portfolio value. Both respect
  reduced-motion settings.
- Money uses Indian grouping (₹1,00,000.00). Changes always carry a sign, a color and a unit.
- Buy and Sell controls are not colored green and red, because those colors mean gain and loss.

## Server changes

1. **Registration and login.** `POST /api/auth/register` takes a team name and PIN, rejects a name
   already in use (also when two arrive together) or any registration once `tradingOpen` is true, creates the entity with
   its cash and starter shares, and returns a token. The new entity is usable at once, with no
   restart. `POST /api/auth/login` takes the same pair and returns a token, the team name and the
   role. A third endpoint says whether a name is taken and whether registration is open.
   Orders are refused while `tradingOpen` is false. PINs are
   hashed with Node's `scrypt`. Tokens last 4 hours **(builder's call)**. The server refuses to
   start without `JWT_SECRET`.
2. **Socket identity.** The handshake sends the token. Entity and role come only from it.
3. **Companies.** `GET /api/companies` (token required) returns the six companies. `Stock` gains
   sector, risk, profile and opening price.
4. **Offers without names.** `book:update` sends price levels (price and total shares), not whole
   orders. Today it includes each order's `entityId`.
5. **Free cash and shares.** The portfolio update includes what is not already committed to open
   orders, so the client does not recompute it.
6. **Average price paid.** The ledger tracks it per holding, and `Position` stores it. Starter
   shares count at the opening price.
7. **Trade sequence.** `Trade` gains an increasing sequence number, so "last price" stays correct
   after a restart (open audit finding).
8. **Messages.** Rejection reasons are written for participants, with no internal ids.
9. **Guard.** `stock:unsubscribe` checks its argument (open audit finding).
10. **No order dropped for waiting.** Every order the server receives is executed in turn, however
    long it waited and even if its sender has gone. Orders are confirmed from memory, then saved by
    a write queue **(owner's decision, replaces write-through)**.

## Web structure

Follows `CLAUDE.md` section 2. Additions: `views/LoginView/` and `store/marketStore.ts`.

- `views/`: `LoginView`, `ParticipantView`.
- `components/`: `PortfolioHeader`, `CompanyList`, `PriceLadder`, `OrderTicket`, `ConfirmOrder`,
  `Holdings`, `OpenOrders`, each in its own folder with its stylesheet and tests.
- `packages/ui`: `Button`, `Badge`, `Card`, `TextField`.
- State: small stores read through hooks. No state or router library in this phase.
- The client subscribes to all six companies, so every price is live.
- Portfolio value is cash plus all shares at their last price (opening price before any trade).

## Testing and verify

- Server tests: registration (duplicate name, closed once trading opens), orders refused before
  opening, login, rejected tokens, average price paid, offers without ids, trade order after a
  restart.
- Web tests (new: Vitest and Testing Library): value and estimate calculations, formatting, stores,
  and each component's states.
- Accessibility check at the end: contrast, keyboard reach, focus order.
- Verify: seed the companies; two people register on separate devices; an order before opening is
  refused; the organizer opens the market; one offers shares and the other buys them; both screens
  update; one drops its connection and recovers. Then the project owner places trades.

## Constraints and risks

- The stack in `CLAUDE.md` section 1 is fixed.
- Orders run one at a time and wait for the database. Against a distant database this can feel slow
  at full headcount (up to 50 people). Keep the server and database in the same region, and measure
  it in Phase 10.

## Left to the builder

Component internals, exact copy not quoted above, and the shape of the stores.
