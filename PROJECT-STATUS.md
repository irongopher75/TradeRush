# Trade Rush: project status

Written for anyone joining the project; last updated 26 December 2026. What comes next is in
[DEVELOPMENT-PLAN.md](DEVELOPMENT-PLAN.md).

## What this is

A live stock market simulator for a college techfest: 60 students, each with their own login, trade six fictional
companies in three one-hour sessions, about 4 hours in all with intermissions, kickoff and wrap-up
(to be confirmed against the venue booking). Prices move only from orders: those of
participants and of two disclosed market bots. It runs once, live, so correctness matters more than
feature count.

## Where things stand

| Phase | What | State |
| --- | --- | --- |
| 0 | Foundations | Merged into `main` |
| 1 | Order-matching engine | Merged |
| 2 | Entities and ledger | Merged |
| 3 | Realtime and persistence | Merged (audit fixes merged as well) |
| 4 | Participant web app | Audit passed, merged |
| 5 | News, rumours, dividends | Audit passed, merged |
| 6 | Margin, shorting, circuit breakers, bots | Audit passed on the second pass, merged |
| 7 | Mergers and demerges | Audit passed on the first pass, merged |
| 8 | Organizer console (no big screen yet) | Audit passed on the first pass, merged |
| 8A | Participant screen redesign (side branch, not a numbered phase) | In design, unmerged. See "Side branch 8A" below |
| 9 | Round orchestration | Audit passed on the second pass, merged |
| 12 | Organizer controls and bot monitor | Merged: suspend and reinstate, End session, Hard stop, the Bots page and the registration switch; not yet checked in a browser or on the deployed server |
| 10 | Hardening and launch | Code merged to `main` on 2026-12-18 (audit pass). The dry run, restore test and Render checks are still open (see "Phase 10" below) |
| 13 | Write batching and security hardening | Audit passed, merged on 2026-12-25 (not yet deployed or migrated) |
| 14 | Quality audit and optimisation | Merged. See [QUALITY-AUDIT.md](QUALITY-AUDIT.md) |
| 15 | Shared trading in groups, sized for 60 logins | Merged |
| 16 | Organizer back and restart controls | Merged |
| 17 | Fair market and safe stop | Merged. Its join codes were removed in phase 19 |
| 18 | New visual theme | Merged |
| 19 | Open registration: no join codes | On `phase-19-open-registration`, not audited or merged |

The first Phase 6 audit found three display faults (an empty margin-call message, profit shown on a
short sale, and a negative "Shares free"). All three are fixed and the second audit passed.

## Read first

1. The standing rules file (stack, folder layout, design rules, workflow). **It is not in
   git**, so a clone does not include it. Ask the project owner for a copy.
2. `README.md`: local setup, organizer commands, game rules and deployment.
3. `CHANGELOG.md`: one paragraph per phase.
4. [architecture.md](architecture.md): how the system is built.

## How we work

- One branch per phase. Branch creation, audit status and merging go through a local coordinator
  tool in `.mcp-coordinator/`, which is also not in git. Ask the owner for it.
- One party writes the code and a separate reviewer audits each phase. Nobody audits their own work.
- The app is deployed, so nothing merges into `main` without the owner's explicit confirmation.
- Tests come first. Conventional commits.
- Nothing committed may name or point to the coding tool: no mention in code, comments, commit
  messages or docs, and no co-author trailers.
- Docs stay current: a change that alters behaviour, setup, commands, environment variables, rules or
  status updates `README.md`, this file, `DEVELOPMENT-PLAN.md` and `CHANGELOG.md` in the same change.
- Two people or agents never share one working folder. Give each its own git worktree
  (`git worktree add -b <branch> ../<folder> <base>`) so branch switches do not collide. Copy the
  untracked standing rules file into a new worktree.

Before any pull request:

```bash
pnpm typecheck --force   # --force: the cache misses changes in packages/shared
pnpm lint
pnpm build
pnpm test
```

## Layout

| Path | Contents |
| --- | --- |
| `apps/server` | Express, Socket.IO, Prisma. `domain/` is pure logic, `services/` joins it to the database |
| `apps/web` | React and Vite participant screen |
| `packages/shared` | Types and rule constants used by both |
| `packages/ui` | Shared controls |

## What was built, phase by phase

### Phase 0: foundations

pnpm and Turborepo monorepo, shared TypeScript and lint configuration, a minimal server and web app
with a socket round-trip.

### Phase 1: order-matching engine

Pure engine with price-time priority, self-trade prevention and order validation, unit tested.
Database moved to Supabase Postgres.

### Phase 2: entities and ledger

Cash, holdings and debt, with all-or-nothing trade settlement and buying-power and holdings checks.

### Phase 3: realtime and persistence

Database schema and repositories, socket rooms, resync after a dropped connection. Audit fixes:
orders handled one at a time, resting orders reserve cash and shares, only the owner can cancel,
payloads validated, whole-paise prices.

### Phase 4: participant web app

Registration and login with a team name and PIN, one trading screen for laptop and phone (market
and limit orders with a confirm step, cancel, live offers, portfolio), design tokens, and the
market-open command.

Two design decisions to know:

- An order is confirmed from memory at once and saved just afterwards, in order, by a single write
  queue that retries until it succeeds. A server **crash** loses writes still waiting; a normal
  stop saves them.
- Only one server instance may run. It holds a database lock; a second one waits.

### Phase 5: news, rumours, dividends

Organizer accounts, news and rumours posted from a terminal to every screen, and dividends.
Participants can only read the feed. A repeated request never pays twice, even after a restart.

### Phase 6: margin, shorting, circuit breakers, bots

- Loans up to ₹1,00,000 and short selling up to ₹50,000 per team, behind one organizer switch.
- Margin calls: below a ratio of 1.5, the team's debt is repaid and positions are closed through
  ordinary orders until the ratio is 1.75.
- A 10% move within 2 minutes halts a company for 60 seconds. Organizers can halt and resume.
- Two bots, Momentum and Contrarian, trading through the same order path as teams.
- Commands `margin:set`, `market:halt`, `market:resume`, `bots:set`, `bank:interest`.
- Participant screen: bank card, short-sale warnings, halt countdown, margin-call notice.

Checks on 11 December: server tests 555 of 555, web tests 374 of 374, typecheck, lint and build
pass. A run against a local server and the real database passed 27 of 27 checks. A forced buy-back
of a short was covered by tests only, not by that run.

### Phase 7: mergers and demerges

- Organizer breaks (`break:start`, `break:end`): a break refuses every new order, including bots and
  margin-call sales. Cancels, loans, repayments, interest and dividends still work.
- Teams merge during a break by invitation, up to 5 per group. The inviting captain leads. Every
  member trades and borrows (changed in Phase 15). A group is a new ledger; logins keep their own ledger id, and the
  server maps members to the group ledger.
- A split dissolves the whole group in proportion to the value each team brought (`team:split` for
  organizers). Rounding goes to the largest contributor, so nothing is created or lost.
- No team or group may hold more than 25% of a company's float (never fewer than 40 shares).
- Membership and the break are rebuilt from saved events at start. Invitations are not saved.
- Participant screen: break banner, Group card, disabled order ticket and Bank actions with the reason.

Checks on 12 December: server tests 648 of 648, web tests 422 of 422, typecheck, lint and build
pass. A run against a local server and the real database passed 28 of 28 checks (cap, break, merge,
captain-only, group loan limit, 6th member refused, split, restart, `team:split`, conservation). It
found that a team registered after boot was shown as "A team" in groups; fixed. The new screens were
not checked in a browser.

### Phase 8: organizer console

- One organizer page: market, break, margin, bots and halts, news, rumour and dividend, interest, a live
  teams table and group split. Organizer login is on the login screen. The terminal commands still work.
- New server pieces: `admin:open` (opens the market from the console) and a live organizer snapshot
  (`admin:state`) pushed at most once a second to organizer sockets only.
- Participant price chart with an off-by-default 10 and 20 minute average and volume toggle.
- The server keeps the last 300 trades per company so a reconnect keeps the chart's history.
- Not built: the big screen, and separate Bank and Regulator panels (decided with the owner).

Checks on 12 December: server tests 671 of 671, web tests 554 of 554, typecheck, lint and build pass. A
run against a local server and the real database passed 21 of 21 checks, including the more-than-50
trades reconnect. The console, the participant screen with the chart, and the break banner and Group
card were looked at in a browser. Contrast, names, labels and focus showed no faults.

### Side branch 8A: participant screen redesign

A redo of the Phase 4 participant screens (a welcome page, a better login and a clearer trading
screen) on branch `phase-8a-participant-ui-redesign`, started from `main` at Phase 7, in its own
worktree. It is not a numbered phase, is not tracked by the coordinator, and touches only `apps/web`
and the shared UI styles. It has not been merged and nothing merges without the owner's say. Phase 8's
console and chart sit on the screens it redoes, so merging both needs care: decide the order first.

The audit passed with two minor notes: a loan borrow or repay does not refresh the organizer's
Teams table at once (it catches up at the next margin check or event), and `OrganizerView.tsx`
imports `Card` and `spokenLoading` without using them.

### Phase 9: round orchestration

- The server keeps the clock for three sessions of 60 minutes (18 minute blocks, 3 minute breaks)
  with 12 minute intermissions and a closing bell, and runs the breaks itself.
- Session 2 opens rumours and dividends; Session 3 opens loans, short selling and mergers and switches
  margin trading on. Session 3 breaks prompt for interest; charging stays manual.
- Round card in the organizer console, `round:*` terminal commands and a participant countdown.
- The round is saved and comes back paused after a restart.
- `round:override` and a faster clock exist only with `ROUND_OVERRIDE_ENABLED=true`, which must be
  unset for the live event.

A compressed run against a local server and the real database covered all three sessions, both
intermissions, the closing bell and two restarts: 61 of 62 checks passed, and the one failure was the
check script expecting a label that the ended state does not carry. The console and participant screens
were looked at at 1440 and 390 px; contrast, names and horizontal overflow showed no faults. Keyboard
order was not checked, and the console was not run on the deployed server.

The first audit found three faults: the group card and the feed composer did not hold locked actions on
screen, and an early override did not mention the margin switch. All three were fixed and the second
audit passed. The new lock lines were covered by tests but not looked at in a browser.

### Phase 10: hardening and launch (code merged; launch checks open)

The code merged to `main` after Gemini's audit passed (2026-12-18). The checks marked "not done" below
are not covered by that audit and still need the owner.

- Built: a per-team order limit (at most 5 `order:submit` in any 2 seconds, counted before validation, so
  about 2.5 a second sustained) with a distinct `rate_limited` answer; and one live connection per team,
  where a new login takes over and the old connection gets `session:replaced` and is closed. The web app
  returns to the login screen on `session:replaced`. The limit and the take-over are covered by
  `tests/ws/sessionLimits.test.ts` and `domain/engine/rateLimiter.test.ts`. The numbers are
  `ORDER_RATE_MAX` and `ORDER_RATE_WINDOW_MS` in `packages/shared`, to be tuned after the load test.
- Also built: login lockout (5 wrong PINs a minute per team, and per address for the organizer, then 429);
  a retry of the first database contact at start (15 tries, 2 seconds apart; `db/retry.ts`); the server
  opens its port before the database lock so a Render redeploy over a running server can finish
  (`startingServer.ts`, not yet tried on Render); `GET /api/trades/:stockId` with a once-per-login
  history load in the web app, so a chart no longer ends at the socket's latest 300 trades; the backup
  scripts `scripts/db-backup.sh` (tried: it saves and reads back) and `scripts/db-restore-check.sh`
  (**not tried**: it needs an empty scratch Postgres, which this machine does not have); a README kill
  switch runbook (halt all companies, pause the round), which relies on tests that already cover a
  halt of all companies and cancels during a halt.
- Load test (`src/tests/load`, `LOAD_TEST=1`), 50 teams on the real database from a laptop, 30 seconds,
  one order per team every 3 seconds (about 17 orders a second, busier than a real hall): orders were
  answered in 12 ms at the median and 55 ms at the 95th percentile, no order was refused for rate, and
  no share or paisa was lost. **Saving to the database fell behind**: 342 writes were unsaved when orders
  stopped, and catching up took 63 seconds (about 8 orders a second from here). At one order per team
  every half second (100 a second, the limit's ceiling) the backlog grew without end (3000 orders needed
  over 6 minutes). Orders are confirmed from memory first, so teams do not notice, but a crash during
  a backlog loses the unsaved orders. **Saving is now batched (Phase 13)**, and re-run locally with a
  simulated 60ms round trip, the same 60-team run went from 1062 unsaved writes to 0. Still
  re-measure from Render, in Singapore, next to the database, before the event.
- With 60 logins (one per student), run on a local database (30 seconds each, no delay added): no writes
  were left unsaved at 12, 60 or 120 orders a second, and at 12 a second each screen received about
  5 kB a second. Not measured from Render or on the venue network.
- Not done: the deployed dry run on the venue network, a tested restore, and the Render redeploy check.
  Cancels are not limited.
- Not checked: a browser, a local server against the real database, or the deployed server.

### Phase 12: organizer controls and bot monitor (merged)

- Built: suspend and reinstate a team (typed `SUSPEND`; saved as event-log rows, so no migration;
  login answers 403 only after the right PIN); **End session** (`END`) and **Hard stop** (`STOP`; replaced
  by **Stop trading** in Phase 17) in
  the round card's "Event controls" block; a **Bots** page with the two market bots' holdings, orders
  placed, failed ticks and last order, pushed in the organizer snapshot; **pause and resume registration**
  (`admin:registration`, saved as a `registration_switch` event-log row and restored at boot; refused once
  the market is open, which closes registration for good).
- Not built, by decision: the organizer cannot see participants' scripts or their uptime.
- Not checked: a browser, a local server against the real database, or the deployed server.

### Phase 13: write batching and security hardening (merged)

- Built: orders and cancels waiting to be saved are written together, up to 50 in one statement
  (`services/writeQueue.ts`), so a backlog costs one database round trip per batch instead of one per
  order. A batch saves whole or not at all; a retry repeats the same batch; feed, ledger and group
  writes stay single and never share a batch.
- A security review of the code and a local, isolated copy of the app (never the live deployment or
  the real database) found no exploitable gap in auth, input validation, rate limiting or the order
  path. It found two real gaps, both fixed: `_prisma_migrations` now has the same row-level-security
  defense as every other table; `qs`, `body-parser` and `ws` are pinned to versions without their known
  denial-of-service advisories (`pnpm-workspace.yaml`). `path-to-regexp`'s and `esbuild`'s advisories
  are left open, with reasons recorded in `CHANGELOG.md`: neither is reachable through this app.
- `pnpm audit --prod` on this branch reports those two advisories and no others.
- Not done: re-measuring the load test on Render, applying the new migration to the real database
  (`pnpm --filter @trade-rush/server db:deploy`, which needs `DIRECT_URL`) and deploying the server.

### Phase 14: quality audit and optimisation

- [QUALITY-AUDIT.md](QUALITY-AUDIT.md) checks 150 signs of careless software and lists the open items in
  the order to take them. `CHANGELOG.md` says what changed.
- Checked on a local copy: 829 server tests (1 load test skipped) and 646 web tests pass, with typecheck,
  lint and build; screens viewed in a headless browser at 1440, 1024, 900 and 390 pixels.
- The new workflow passes on GitHub for this branch.
- Not checked: the deployed site, real phones, a keyboard-only walk-through.

## Deployment

| Part | Host | Note |
| --- | --- | --- |
| Web | Vercel, <https://trade-rush-eight.vercel.app> | |
| Server | Render, <https://traderush-qtyk.onrender.com> | Free plan, for testing only. Auto-deploy off |
| Database | Supabase Postgres | **One database, shared by local development and Render** |

Because the database is shared:

- Server tests use the local compose database (`TEST_DATABASE_URL`), not this one.
- Never run `db:migrate` against it. Use `db:deploy`.
- Never run `market:open` while developing: it closes registration and cannot be undone by command.
- A local server cannot start while Render is running, because Render holds the lock. Suspend
  Render first, and only with the owner's agreement.
- A Render deploy over a running server times out: the new server waits for the lock before it opens a
  port, and Render stops the old one only after the port opens. Suspend the service first, then resume
  it and deploy. Phase 10 changed the server to open its port first, which should fix this; not yet tried on Render.

## Known gaps

- **To settle before the event:** one person can register any number of teams (see phase 19). Until then the
  organizer compares the teams table with the people in the room and suspends extra teams.
- A server whose database stays unreachable for about 30 seconds at start exits with an error; Render then restarts it. Only the first contact is retried.
- Dividend receipts ("You received ₹…") are not shown again after a page reload.
- A bot announcement lost in a crash is not posted again.
- Halts are held in memory, so a restart lifts them. The round comes back paused, so nothing trades until it is resumed.
- In a group, a five-figure "Value now" can wrap onto two lines in the My shares table on a laptop.
- Orders carry no request id, so an order sent twice is placed twice. The web app does not resend; a
  participant's own script could.
- There are no error alerts: someone has to watch the server log on the day.
- A round request retried across a server restart can act twice.
- In a compressed run the on-screen countdown is not scaled.
- Group invitations are held in memory, so a restart drops them. A member who brought almost nothing can leave a split with slightly more debt than cash because each is rounded down on its own.
- Loan interest is charged by hand; the round only prompts for it.
- Speed has not been measured with the server near the database.
- The server tests can hit dropped database connections when run with many workers at once; with 1 to 4 workers they pass.

### Phase 15: shared trading in groups, sized for 60 logins

- Each student has one login; 60 are expected. Every member of a group trades, cancels, borrows and
  repays; the captain alone invites, accepts and splits.
- Checked on a local database: 828 server tests (1 load test skipped) and 644 web tests pass, with
  typecheck, lint and build. One earlier full server run had three timeouts in the organizer feed
  tests; three runs of that file alone and two later full runs passed, so the cause is not known.
- Not checked: a browser, or the deployed server.

### Phase 16: organizer back and restart controls

- The console can move the clock back one step (no money moves), restart any session reached, or
  restart the whole event. A restart puts money, shares, loans, groups and prices back. This is a
  change to the earlier rule that data carries through all sessions: it still does, unless the
  organizer restarts. Posted news stays.
- These controls are on the console only, not the terminal.
- Checked on a local database: 843 server tests (1 load test skipped) and 649 web tests pass, with
  typecheck, lint and build; a real server run, including a reboot after a restart; and a screenshot
  of the console.
- Not checked: the deployed server, a student's screen reloading in a real browser, or a restart with
  60 students trading. Try one in the dry run.

### Phase 17: fair market and safe stop

A review of the whole app, attacking a real server on a throwaway database, found that two students
could set everyone's wealth with one share, that merging put weak teams first, that one person could
hold any number of accounts, and that a stop was lost on a restart. This phase fixes the eight most
urgent points; `CHANGELOG.md` lists them and `README.md` has the new rules.

- **Rules assumed, for the owner to confirm:** students are ranked by their share of a group's value,
  with groups listed for a separate prize; a price band of 10%; a stop also stops trading; a suspended
  team stays in the ranking, marked.
- Checked on a local database: 895 server tests (1 load test skipped) and 686 web tests pass, with
  typecheck, lint and build. The attacks were run again on a real local server and all failed. The new
  screens were looked at in a browser at laptop and phone widths.
- Not checked: the deployed server, a hall of 60 real browsers, or how the averages feel in a real game.
  Try them in the dry run, with a few people told to cheat.

### Phase 18: new visual theme

The owner chose to replace the dark look in the whole app, and then to match a separate page design. That
design covers the front page only; the other screens take its colours, type and blocks. No rule or message
changed. On the server only the place of the company list did (now `packages/shared/src/companies.ts`).

- Light grey page, near-black header, yellow for what is the student's own and for the main action. Green
  and red still mean gains and losses only. Alerts are solid near-black. The font is Archivo.
- The order book is drawn as blocks: black for buyers, white for sellers, yellow for your own shares.
- Companies are tabs along the top. On a laptop of 1366 by 768 the chart, the order book and the order
  ticket are on screen together.
- The front page follows the design section by section. Where the design's text did not match the real rules
  the text was changed: every member of a group trading, cash repaid first in a margin call,
  the 10% price limit, and net value at the average price. It also has the way in for existing teams and
  organizers, which the design left out. `/#register` opens the page on the form.
- The front page says that students may trade with their own script. The manual for it is not written yet
  (Phase 11).
- The practice order book is drawn on a canvas. Its buttons, figures and messages are ordinary text, and
  everything but picking an exact price also works from the keyboard. White and yellow blocks have a low
  contrast against the grey (1.5 and 1.1 to 1), as in the design; on the trading screen every price also has
  its count of shares in text.
- Checked: 745 web tests, 895 server tests, typecheck, lint and build. A team was registered, logged out
  and logged in through the page. Every screen was looked at in one desktop browser against a local server,
  at widths from 360 to 1920, with halts, a break, a stop, a margin call, a group, the final standings and a
  lost connection. The contrast of text and control edges was calculated.
- Not checked: a real phone, a projector or a dim hall, a screen reader, or any other browser. The person
  who built the screens also checked them, so the audit is their first independent look.

### Phase 19: open registration (not audited, not merged)

The owner dropped the join codes of phase 17. A team name and a PIN register a team, as before.

- The `JoinCode` table, its migration and the `join:codes` command are removed. By the record in this file
  the migration was only ever applied to throwaway local databases, so there is nothing to undo.
- **Open issue, which the owner will come back to:** one person can register any number of teams, each with
  its own ₹1,00,000, and nothing in the code notices (20 were accepted in under a second on a local server). The organizer can pause registration, compare the teams table
  with the people in the room before opening the market, and suspend a team.
- Checked on a fresh local database: 878 server tests (1 load test skipped) and 743 web tests pass, with
  typecheck, lint and build. A team was registered, logged out and logged in through the page.
- Not checked: the deployed server.
