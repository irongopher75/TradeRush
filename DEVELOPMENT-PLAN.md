# Trade Rush: development plan for the remaining phases

Written 11 December 2026. Current state is in [PROJECT-STATUS.md](PROJECT-STATUS.md).

Sources: the owner's phase list and the event proposal PDF. This is an outline, not a design.
Each phase gets its own design and task plan, approved by the owner, before any code. Where this
file and the owner's standing rules disagree, the standing rules win.

Rules for every phase: tests first, the verify step passes, a separate reviewer audits it, and the owner confirms
the merge. Do not start a phase while an earlier one is half finished.

## Before Phase 10

Phase 9 is merged. Now
redeploy the server (Render does not deploy by itself) and the web app, and check that both run the
same version.

## Phase 7: mergers and demerges (merged)

**Goal:** participants join into trading groups and split again at breaks.

Scope:

- Merge with every party's consent, capped at 4 or 5 members (the owner's rules: a 6th is blocked).
- Cash, holdings, debt and shorts pool into one entity. Every member trades; the captain decides who
  joins and when to split (changed in Phase 15; before that only the captain traded).
- Members cannot leave until a market break.
- Demerge only at a break, split in proportion to each member's contribution and the profit or loss
  since.
- The merge is announced in the feed (and later on the big screen).

Where it lives: `domain/entities/merge.ts` and `demerge.ts`, `services/entityService.ts`,
`ws/handlers/entities.ts`.

Main risks: money or shares created or lost in rounding; open orders, margin calls and shorts at the
moment of a merge or split.

Verify: the cap blocks a 6th member, and a split is proportional with nothing created or lost.

Decide before design: 4 or 5; how a "market break" is signalled before Phase 9 exists; what happens
to a captain who disconnects; who gets odd shares and odd paise.

## Phase 8: organizer console (merged; big screen later, if wanted)

**Goal:** organizers stop using the terminal, and the hall can watch.

Scope:

- Bank panel: loans, debts, interest, margin calls.
- Regulator panel: halts and resumes, margin and bot switches, news and dividends.
- Big screen: ticker, candlestick chart (`lightweight-charts`), leaderboard.
- Both panels write through the same server path as the terminal commands, so there is one audit
  trail.

Where it lives: `views/BankPanel`, `views/RegulatorPanel`, `views/BigScreenView`.

Skills required by the owner's rules: `ui-consistency:*`, `frontend-design`, `apple-design`, `dataviz`.

Verify: a manual halt shows on the panel and the big screen from the same event stream.

## Side branch 8A: participant screen redesign (in design, unmerged)

A visual redo of the Phase 4 participant screens, built in a separate worktree off `main`. Web only:
no server, shared-type or store changes. It must keep every Phase 5 to 7 screen working. Merge order
against Phase 8 is the owner's decision.

## Phase 9: round orchestration (merged)

**Goal:** the event runs from admin controls alone.

Scope:

- 3 sessions of 60 minutes, each three 18 minute trading blocks with two 3 minute breaks, and a 12
  minute intermission between sessions; then the closing bell. About 4 hours in all with kickoff and
  wrap-up, to be confirmed against the venue booking.
- "Open market" happens once, before Session 1. Prices, holdings, cash and history carry through.
- Start, pause, resume, skip, extend, close and a guarded override.
- Features by session: trading and news in Session 1; rumours and dividends from Session 2; loans,
  short selling and mergers from Session 3.
- Loan interest prompted at the Session 3 breaks and charged by the organizer, never automatically.
- Market close, with no new orders afterwards.
- Not built: tutorial mode, interim leaderboard, scenario news content.

Where it lives: `domain/rounds/`, `services/roundService.ts`.

Verify: a full dry run through admin controls, spanning all 3 sessions and both intermissions, with
no code changes during the run. Still to be done.

## Phase 10: hardening and launch

**Status:** code merged to `main` on 2026-12-18. Open and not covered by the audit: the deployed dry run
of all 3 sessions, a tested restore, the Render redeploy check, and a load re-test from Render.

**Goal:** safe to run once, live.

Scope:

- Login rate limiting (HTTP). This is required, not optional. Built.
- Per-team order rate limit and one connection per team. Built (see the changelog); tune after the load test.
- Server retries the database at start. Built for the first contact only.
- Kill switch that pauses the whole market at once. Built in Phase 17: **Stop trading** on the console.
- Paid, always-on server in the same region as the database. The free plan sleeps and can lose
  orders.
- Test a redeploy: the old and new server must not overlap.
- Load and speed test with 60 participants. Tool built; first result: saving to the database lags at busy rates (see PROJECT-STATUS). Re-measure from Render.
- Real dry run on the venue network, with a backup hotspot.
- Database backup before the event, and a tested restore.
- Separate test data from event data. Today one database serves everything.
- Feature freeze before the dry run. No code deploys during the event.
- Deploy checklist, round controls: set `ROUND_OVERRIDE_ENABLED=true` on the server only for the dry run
  (it also allows `ROUND_TIME_SCALE`), then remove it and confirm it is unset before the live event.
  A live event must refuse `round:override`.

Verify: a complete mock event on the deployed instance, start to finish.

## Phase 14: quality audit and optimisation

**Status:** built on its own branch. The open items, in order, are at the end of
[QUALITY-AUDIT.md](QUALITY-AUDIT.md); the first is the deployed dry run, restore test and venue test.

## Phase 15: shared trading in groups, sized for 60 logins

**Status:** built on its own branch. Each student has one login and 60 are expected. Every member of a
group trades, borrows and repays with the shared money, so nobody waits while a captain plays.

## Phase 16: organizer back and restart controls

**Status:** built on its own branch. The organizer can move the clock back a step (clock only), and
restart a session or the whole event (money, shares and prices too). Use a restart once in the dry run.

## Phase 17: fair market and safe stop

**Status:** built on its own branch, waiting for audit. No order may be more than 10% from the recent
price, wealth is counted at an average price, members of a group are ranked by their own share, the final
standings are saved at the bell, and one press stops trading.

Verify: in the dry run, tell ten people to cheat and see that nobody gains by it.

## Phase 18: new visual theme

**Status:** built on its own branch. The dark look is replaced in the whole app, the order book is drawn as
blocks, and the login page is a full front page that explains the game. No rule changed.

Verify: in the dry run, ask a few students who have never traded what the black, white and yellow blocks
mean, and look at the screens on real phones and in the hall's light.

## Phase 19: open registration

**Status:** built on its own branch. The owner dropped the join codes of phase 17: a team name and a PIN are
enough to register.

Verify: in the dry run, register everyone, compare the teams table with the people in the room, and suspend
one extra team.

Still open, to settle before the event: one person can register any number of teams. The organizer can only
catch it by hand for now.

Next, in order: the audit and merge of phase 19; deploying the server; the open issue above; the dry run.

## In the event proposal but in no phase yet

The proposal promises these. The owner needs to place each in a phase or drop it.

| Item | Suggested phase |
| --- | --- |
| No entity may hold more than 25% of a company's shares | 7 |
| Regulator fines and short suspensions | 8 |
| Tutorial mode with practice money | Not built in 9 |
| Sound cues and full-screen alerts on large moves | 8 |
| 60 second final-bell countdown | Not built in 9 (the step countdown is) |
| Final ranking | Built in 17, by net value |
| Prize for best risk-adjusted return | Not built |
| Prize for most accurate rumours | See below |
| Spectator prediction poll by QR code | Optional, 8 |

## Differences to settle

| Topic | Proposal | Project today |
| --- | --- | --- |
| Participants | 20 to 30 | 60, one login each, confirmed by the owner on 2026-12-25 |
| Starting capital | ₹1,00,000 cash | ₹80,000 cash plus shares, ₹1,00,000 in total |
| Rumours | Participants' posted rumours are scored | Only organizers post; participants read (owner's decision) |
| Market makers | Volunteers place orders | Two automatic bots |

## Open questions

- Event date, and so the feature-freeze date.
- Who runs the Bank and Regulator desks, and what they need on screen.
- Budget for the paid server.
- How the new teammate splits the work. Phase 8's screens and Phase 7's rules touch different files
  and suit two people, once the shared types are agreed first.
