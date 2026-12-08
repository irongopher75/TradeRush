# Phase 4 design: core participant frontend

Status: awaiting approval. Items marked **(builder's call)** were not discussed and can be changed.

## Intent

Participants log in with a team code and PIN, see their money and the six companies at a glance, and
trade against the live engine. The event runs once, so every screen must handle its loading, empty,
error and disconnected states.

The phase is done when a real person trades against the live engine.

## Goals

- Team code and PIN login that issues a signed token. The server stops trusting a claimed
  `entityId` or role.
- One trading screen for the participant, usable on a laptop and on a phone.
- Market and limit orders, a confirm step before each order, and cancelling of open orders.
- The design token set and the shared `packages/ui` controls.
- Seeded companies and participant accounts.

## Not in this phase

Tutorial mode, news, rumours, dividends, charts, margin, short selling, circuit breakers, mergers,
organizer panels, big screen, round control (trading is always open), login rate limiting, and
deployment.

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

A seed command creates the companies and a chosen number of participants (default 30). It prints
each team code and PIN once, for handing out. Only PIN hashes are stored. It refuses to run if
participants already exist, so it cannot overwrite a live market.

## Screens

### Login

Team code, PIN and one button. States: idle, checking, wrong code or PIN, server unreachable.
A rejected or expired token returns here.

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

1. **Login.** `POST /api/auth/login` takes a team code and PIN and returns a token, the team name
   and the role. PINs are hashed with Node's `scrypt`. Tokens last 4 hours, which covers the event
   without a mid-round login **(builder's call)**. The server refuses to start without
   `JWT_SECRET`.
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

- Server tests: login, rejected tokens, average price paid, offers without ids, trade order after
  a restart.
- Web tests (new: Vitest and Testing Library): value and estimate calculations, formatting, stores,
  and each component's states.
- Accessibility check at the end: contrast, keyboard reach, focus order.
- Verify: seed the market; two participants log in on separate devices; one offers shares and the
  other buys them; both screens update; one drops its connection and recovers. Then the project
  owner places trades.

## Constraints and risks

- The stack in `CLAUDE.md` section 1 is fixed.
- Orders run one at a time and wait for the database. Against a distant database this can feel slow
  with 30 people. Keep the server and database in the same region, and measure it in Phase 10.

## Left to the builder

Component internals, exact copy not quoted above, and the shape of the stores.
