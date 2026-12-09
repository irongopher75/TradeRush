# Phase 5 design: news, rumours and dividends

Status: draft for the project owner. Items marked **(builder's call)** were not discussed and can be changed.

## Intent

Give the organizers three ways to move the story of the event without touching prices directly:
**news** (company announcements), **rumours** (unconfirmed hints) and **dividends** (cash paid per share to
the people who hold a company). Participants read all of it live on the trading screen. Prices still
move only from participants' own orders.

The phase is done when a rumour changes no price by itself, and news reaches every connected screen
instantly (the phase 5 verify step in `CLAUDE.md`).

## Goals

- An organizer can log in on their own account and post news, post a rumour, or pay a dividend,
  while the market is running.
- Every connected participant sees a new item at once, without waiting for the database.
- A participant who joins late or reconnects sees the latest items.
- A dividend credits cash to every holder of the company at that moment, exactly, and never moves
  a price.
- Items and dividends survive a server restart.

## Not in this phase

Organizer screens (phase 8; this phase uses command-line tools), round control and scheduled news
(phase 9), the big-screen ticker and sound cues (phase 8), participant-posted rumours and the
"most accurate rumours" prize (the owner chose organizer-only rumours: judge that prize by hand),
rumour true/false reveals, editing or deleting a posted item, news that changes a price by itself,
login rate limiting (phase 10).

## Anti-goals

- Any item, rumour or dividend that moves a price or an order book directly.
- A participant, or anyone without an organizer login, posting an item or paying a dividend.
- A dividend paid twice by accident.
- A news card that could be mistaken for a generic notifications panel.

## Approaches

How the organizer's action reaches the server. The server holds the live ledger in memory and saves
it in the background, so a command that only writes to the database cannot pay a dividend and would
not be instant.

| Approach | Trade-off |
| --- | --- |
| Command-line scripts that write to the database (like `market:open`) | Not instant, and cannot touch the live ledger. Ruled out. |
| Organizer endpoints behind a shared secret key | Simple and instant. No organizer identity. |
| **Organizer login over the live connection (chosen by the owner)** | Same speed, a real organizer account and role that phase 8's panels reuse. More code now. |

Rumours: organizer-only (chosen), over participant-posted with an organizer ruling, and over
participant-posted with physical token codes.

## Organizer accounts

- A command creates an organizer: `pnpm --filter @trade-rush/server organizer:create <name>`. It asks for a
  passphrase of at least 12 characters (hidden input), hashes it with scrypt like participant PINs, and
  stores a `User` with role `admin`, no entity, and `teamCode` `organizer:<name>`. The colon cannot occur in a
  participant name, so the two kinds of account never collide **(builder's call)**.
- `POST /api/auth/organizer` takes name and passphrase and returns a signed token with role `admin`
  and no entity. It is a separate endpoint so participant PIN rules and the name-status check are
  untouched. Tokens last 4 hours **(builder's call)**.
- The socket accepts an admin token without an entity. An admin socket receives the feed and market
  status, and nothing about portfolios, orders or books. Order handlers refuse any socket that has no
  entity.
- The server checks `role === "admin"` from the token on every organizer event. Nothing the client
  sends can grant it.
- An admin socket cannot subscribe to a company: `stock:subscribe` and `stock:unsubscribe` ignore it, so
  it never receives books or trades.

## The feed

One saved list of items, newest last.

- Item: `id`, `type` (`news`, `rumour`, `dividend`), optional `stockId`, `headline` (1 to 140 characters),
  optional `body` (up to 500), `postedAt`, and for a dividend the amount per share.
- Plain text only. Trimmed. The server refuses empty or oversize text and an unknown company.
- Stored in the existing `EventLog` table (type, JSON payload, time) **(builder's call)**, written through the
  same background write queue as orders.
- The server keeps the latest 50 in memory. A connecting socket receives them; a new item is sent
  to every socket at once, before it is saved.
- A rumour is shown as "Rumour", with a plain "unconfirmed" label. It is a feed item and nothing more:
  it touches no book, trade, price or portfolio.

## Dividends

- The organizer names a company and an amount per share in rupees (more than 0, at most 2 decimal
  places, and not more than the company's last price, which catches a typo) **(builder's call)**.
- The server credits `shares x amount` to every entity holding that company at that moment, shares
  reserved in open sell orders included. Whole paise, so there is no rounding. Prices and order books do
  not change.
- The credit is applied in memory in one step, with no await in between, so it cannot interleave with an
  order. It is saved in one database statement together with its feed item.
- Each holder gets their cash through the usual portfolio update, and a one-time notice for that item
  ("You received ₹40.00"). The notice is not saved: a holder who was offline sees only their new cash and
  the feed line.
- The command-line tool shows the company, amount and the total it will pay, and asks the organizer
  to type the company's symbol before sending, because there is no undo **(builder's call)**.
- Each organizer event carries a request id made by the tool. The server remembers the latest ids and
  answers a repeat with the original result instead of acting again, so a retry after a dropped
  connection cannot pay twice. If the tool gets no answer it prints "Unknown. Check the feed before
  trying again." The saving statement for a feed item is also safe to repeat.
- A dividend is refused while trading has not opened, because people who register later would miss it.
  News and rumours can be posted at any time, so the tools can be rehearsed before the event.
- The amount is whole paise. Credits are rounded to paise like the order settlement does, so
  floating-point error cannot leave fractions.
- "The company's last price" is its last trade, or its opening price before any trade.
- A dividend write carries no "saving" keys: the holder's company is not held on screen while it saves,
  because only cash changes.

## Command-line tools

`organizer:create`, `news:post`, `rumour:post` and `dividend:pay`, in `apps/server/src/scripts/`. The three
posting tools are thin socket clients: they log in (name from the environment or a prompt, passphrase
from a hidden prompt, or `ORGANIZER_PASSPHRASE` for scripting), connect, emit one event, wait for the
server's answer, and print it. They show the text to be sent and ask for a yes before sending.
They carry no logic of their own. They need no server secrets: the server address comes from
`SERVER_URL` (default `http://localhost:4000`), not from the server's own environment file.

## Participant screen

- A **News** card on the trading page: items newest first, each with a type label, the company
  symbol when there is one, headline, body and time (the same time format as elsewhere). A dividend
  shows "Paid ₹2.50 per share", and "You received ₹40.00" for the person who got it.
- Wide screens: below the company list in the left column, with a capped height and its own scroll
  so fifty items do not stretch the row. Phones: between the company list and "My shares" **(builder's call)**.
- Phones hide the company list while a trader is on a company's ticket, so a **news strip** sits at the top of
  the trading page on every screen size: the latest headline on one line, with the unread count. Tapping it
  brings the News card into view (on a phone it returns to the list screen first). The unread count lives in
  the feed store and clears when the card is seen **(builder's call)**.
- Times show as 24-hour `HH:mm` in the viewer's own time zone, from a new formatter in `lib/format.ts` **(builder's call)**.
- States: loading before the first list arrives, empty ("No news yet. Announcements appear here the moment
  they are posted."), disconnected (the existing banner and "not live" treatment), populated.
- A new item flashes briefly (not with reduced motion), raises an unread count on the card while it is
  out of view, and is announced politely to screen readers without moving focus. No pop-up or toast.
- Rumours and news use neutral labels. The gain, loss, warn and accent colors keep their meanings.

## Server changes

1. `TokenClaims` has an optional entity; an admin token has none. The socket handshake accepts an
   admin without an entity and refuses a participant without one.
2. New `feedService` (in `services/`): validates items, keeps the latest 50, assigns ids and times, hands
   saves to the write queue. New `feedRepo` (in `db/repositories/`). New `ws/handlers/admin.ts` with
   `admin:news`, `admin:rumour` and `admin:dividend`, each answering with an acknowledgement.
3. `EntityService` gains a credit operation. The write queue gains an entry kind for a dividend (many
   cash updates plus one feed row in one statement) and one for a plain feed item.
4. Socket events to participants: `feed:recent`, `feed:item`, `dividend:received`.
5. `POST /api/auth/organizer`, the `organizer:create` command, the three tools above.
6. The auth rules in `PHASE-4-DESIGN.md` stay as they are: participants cannot become organizers.

## Testing and verify

- Server tests: a rumour leaves every book, trade list, price and portfolio unchanged; a dividend credits the
  exact amounts, leaves positions and prices unchanged, and skips entities with no shares; refusals (not an
  organizer, unknown company, empty text, amount too large or too precise); late joiner receives the latest
  items; a restart keeps the feed and the credited cash; an admin socket cannot place an order and a
  participant socket cannot post.
- Delivery: 50 connected sockets all receive a new item well under a second, before it is saved.
- Web tests: the News card in each state, the unread count, the announcement, a dividend item with and
  without a personal receipt.
- Verify: two participants and an organizer; the organizer posts news, then a rumour, then pays a
  dividend. Both screens show each item at once, prices and books do not move, cash goes up by exactly the
  expected amount, and a restart keeps all of it.

## Constraints and risks

- The stack in `CLAUDE.md` section 1 is fixed. Memory is the truth and saving is in the background, as in phase 4.
- There is no undo for a dividend or an item. The command-line tools confirm before sending.
- Organizer passphrases can be guessed until login rate limiting exists (phase 10). The passphrase length
  limit is the only protection for now. Use a strong passphrase and do not run organizer login on a public
  address before phase 10.
- A server crash loses saves still waiting, as in phase 4, including a dividend or feed item. Credited cash
  is then not saved either, so the two stay consistent.

## Left to the builder

Component internals, exact copy not quoted above, the shape of the feed store, and how the tools prompt.
