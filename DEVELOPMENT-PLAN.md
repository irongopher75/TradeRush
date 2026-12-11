# Trade Rush: development plan for the remaining phases

Written 11 December 2026. Current state is in [PROJECT-STATUS.md](PROJECT-STATUS.md).

Sources: the phase list in `CLAUDE.md` and the event proposal PDF. This is an outline, not a design.
Each phase gets its own design and task plan, approved by the owner, before any code. Where this
file and `CLAUDE.md` disagree, `CLAUDE.md` wins.

Rules for every phase: tests first, the verify step passes, Gemini audits it, and the owner confirms
the merge. Do not start a phase while an earlier one is half finished.

## Before Phase 7: finish Phase 6

1. Push the audit fix (`48a207f`) and mark the phase ready again.
2. Gemini re-audits.
3. Owner confirms, then the coordinator merges it into `main`.
4. Redeploy the server and web app and check both.

## Phase 7: mergers and demerges

**Goal:** participants join into trading groups and split again at breaks.

Scope:

- Merge with every party's consent, capped at 4 or 5 members (`CLAUDE.md`: a 6th is blocked).
- Cash, holdings, debt and shorts pool into one entity. One captain trades; others view and advise.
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

## Phase 8: organizer panels and big screen

**Goal:** organizers stop using the terminal, and the hall can watch.

Scope:

- Bank panel: loans, debts, interest, margin calls.
- Regulator panel: halts and resumes, margin and bot switches, news and dividends.
- Big screen: ticker, candlestick chart (`lightweight-charts`), leaderboard.
- Both panels write through the same server path as the terminal commands, so there is one audit
  trail.

Where it lives: `views/BankPanel`, `views/RegulatorPanel`, `views/BigScreenView`.

Skills required by `CLAUDE.md`: `ui-consistency:*`, `frontend-design`, `apple-design`, `dataviz`.

Verify: a manual halt shows on the panel and the big screen from the same event stream.

## Phase 9: round orchestration

**Goal:** the event runs from admin controls alone.

Scope:

- State machine for the run of show: registration, tutorial, 4 rounds of 25 minutes, 8 minute
  breaks, closing bell.
- Start, pause and advance controls.
- Features switch on by round: news and dividends from round 2; mergers, shorting and loans from
  round 3.
- Automatic loan interest per round.
- Market close, with no new orders afterwards.

Where it lives: `domain/rounds/roundStateMachine.ts`, `services/roundService.ts`.

Verify: a full dry run through admin controls, with no code changes during the run.

## Phase 10: hardening and launch

**Goal:** safe to run once, live.

Scope:

- Login rate limiting. This is required, not optional.
- Server retries the database at start.
- Kill switch that pauses the whole market at once.
- Paid, always-on server in the same region as the database. The free plan sleeps and can lose
  orders.
- Test a redeploy: the old and new server must not overlap.
- Load and speed test with 50 participants.
- Real dry run on the venue network, with a backup hotspot.
- Database backup before the event, and a tested restore.
- Separate test data from event data. Today one database serves everything.
- Feature freeze before the dry run. No code deploys during the event.

Verify: a complete mock event on the deployed instance, start to finish.

## In the event proposal but in no phase yet

The proposal promises these. The owner needs to place each in a phase or drop it.

| Item | Suggested phase |
| --- | --- |
| No entity may hold more than 25% of a company's shares | 7 |
| Regulator fines and short suspensions | 8 |
| Tutorial mode with practice money | 9 |
| Sound cues and full-screen alerts on large moves | 8 |
| 60 second final-bell countdown | 9 |
| Final ranking and prize for best risk-adjusted return | 8 or 9 |
| Prize for most accurate rumours | See below |
| Spectator prediction poll by QR code | Optional, 8 |

## Differences to settle

| Topic | Proposal | Project today |
| --- | --- | --- |
| Participants | 20 to 30 | `CLAUDE.md` says 30 to 50 |
| Starting capital | ₹1,00,000 cash | ₹80,000 cash plus shares, ₹1,00,000 in total |
| Rumours | Participants' posted rumours are scored | Only organizers post; participants read (owner's decision) |
| Market makers | Volunteers place orders | Two automatic bots |

## Open questions

- Event date, and so the feature-freeze date.
- Who runs the Bank and Regulator desks, and what they need on screen.
- Budget for the paid server.
- How the new teammate splits the work. Phase 8's screens and Phase 7's rules touch different files
  and suit two people, once the shared types are agreed first.
