# Quality audit: 150 signs of careless software

Audit date: 25 December 2026, on `phase-14-quality-audit-and-optimisation`.

This list covers how the product behaves and how it is built. The project rules already list the
visual tells of a generic landing page; this audit does not repeat that list.

**How it was checked.** Source searches, the test suites, and a local copy with its own database and
simulated trading, viewed in a headless browser at 1440, 1024, 900 and 390 pixels wide. The deployed
site, real phones and the venue network were not checked.

| Verdict | Meaning | Count |
| --- | --- | --- |
| PASS | Checked, not present | 95 |
| FIXED | Was present, fixed in this phase | 28 |
| PARTLY | Improved or covered in part | 3 |
| OPEN | Present, not fixed | 20 |
| NOT CHECKED | Not verified, so no claim is made | 4 |

## A. Visual design and layout

| # | Should not have | Verdict | Note |
| --- | --- | --- | --- |
| 1 | Colours written outside the design tokens | PASS | Only the favicon and the browser theme colour, which cannot read a token |
| 2 | Pixel sizes written outside the tokens | PASS | A few layout thresholds are written in `rem` |
| 3 | More than one typeface | PASS | |
| 4 | Figures that jitter as they update | PASS | Tabular figures everywhere |
| 5 | Spacing off the 8 px scale | PASS | |
| 6 | A different corner radius per component | PASS | Two radius tokens |
| 7 | Decorative gradients, blurred glass or shadows | PASS | |
| 8 | Emoji used as icons | PASS | |
| 9 | Accent colour used as decoration | PASS | Primary action, selection and focus only |
| 10 | Gain and loss colours used for anything but money | PASS | |
| 11 | Alert colour that reads as a loss | PASS | Amber is separate from red |
| 12 | A chart squeezed into a sliver when the market opens | FIXED | At least 30 minutes wide |
| 13 | A chart that overflows its column after a resize | FIXED | |
| 14 | A player's shares below the first screen | FIXED | Visible at 1440 x 900 |
| 15 | A page much longer than it needs to be | FIXED | 2420 px to 1450 px |
| 16 | Sideways scrolling | PASS | None at any width checked |
| 17 | Layout that follows the window, not the space it has | FIXED | Container queries |
| 18 | Buttons stretched full width for no reason | FIXED | Organizer console |
| 19 | A selected tab nobody can read | FIXED | Contrast was 1.24 : 1 |
| 20 | Panels showing a form that cannot be used | FIXED | Locked group panel shows the reason only |
| 21 | A rare action as prominent as the main one | FIXED | Log out, organizer login |
| 22 | A mostly empty first screen | FIXED | Login screen |
| 23 | More data than a first-time player can read | FIXED | Order book shows five price levels, not eight |
| 24 | Related figures stacked on a phone | FIXED | Cash and countdown share a row |
| 25 | A default favicon or page title | PASS | |

## B. Interaction

| # | Should not have | Verdict | Note |
| --- | --- | --- | --- |
| 26 | One error that blanks the whole screen | FIXED | Error screen with a reload button |
| 27 | Money or irreversible actions without confirmation | PASS | |
| 28 | Actions with no pending state | PASS | |
| 29 | A button that can be pressed twice while working | PASS | |
| 30 | Vague error messages | PASS | Refusals give the reason |
| 31 | A lost connection that still looks live | PASS | Badge changes, figures fade |
| 32 | A reload that signs the player out | PASS | |
| 33 | A login that expires during the event | FIXED | 4 hours to 12 hours |
| 34 | A reconnect that leaves old or shortened data | PASS | History is loaded again |
| 35 | A blank screen while loading | PASS | |
| 36 | A blank space where there is nothing to show | PASS | |
| 37 | The order form far from the price on a phone | PARTLY | About 1600 px down, now about 900 px |
| 38 | A slow save that blocks the next order | OPEN | Deliberate earlier choice; owner to decide |
| 39 | No way to recover a forgotten PIN | PASS | The organizer resets it from the terminal |
| 40 | Invalid input that can be submitted | PASS | Checked in the browser and on the server |
| 41 | A disabled button with no reason given | PASS | |
| 42 | Unsaved work the organizer cannot see | FIXED | Console shows the number waiting |
| 43 | A refusal that does not say what is possible | FIXED | A refused sale says how many shares are free |
| 44 | Focus lost when moving between views on a phone | PASS | |
| 45 | Test-only controls visible in a live event | PASS | Shown only if the server allows overrides |

## C. Words

| # | Should not have | Verdict | Note |
| --- | --- | --- | --- |
| 46 | Marketing buzzwords | PASS | |
| 47 | Unexplained trading jargon | PASS | Order types, order book and candles are explained |
| 48 | Maths notation in a plain warning | FIXED | "±" replaced by a sentence |
| 49 | Money without a currency sign or two decimals | FIXED | Bot activity |
| 50 | The product name written different ways | PASS | |
| 51 | Placeholder or unfinished text | PASS | |
| 52 | Generic button labels | PASS | |
| 53 | Mixed capitalisation in labels | PASS | On the screens viewed |
| 54 | A new player not told how the game works | FIXED | Three rules on the login screen |
| 55 | Hype punctuation | PASS | |
| 56 | No page description | FIXED | |
| 57 | Internal values on screen, such as `undefined` or `NaN` | PASS | On the screens viewed |

## D. Accessibility

| # | Should not have | Verdict | Note |
| --- | --- | --- | --- |
| 58 | Text contrast below 4.5 : 1 | PASS | Login, trading, console and bots screens |
| 59 | A control with no accessible name | OPEN | Only the chart library's logo link, left as its licence ships it |
| 60 | A tap target under 44 px | OPEN | The same link |
| 61 | A removed focus outline | PASS | |
| 62 | Clickable things that are not buttons or links | PASS | |
| 63 | Colour as the only signal | PASS | Signs, and hollow or solid candles |
| 64 | Movement that ignores the reduced-motion setting | PASS | The price flash changes colour only |
| 65 | A missing or repeated page heading | PASS | |
| 66 | Inputs without labels | PASS | |
| 67 | No declared page language | PASS | |
| 68 | Changes a screen reader is not told about | PASS | Status and alert regions |
| 69 | Zoom disabled on phones | PASS | |
| 70 | Steps that need a mouse | NOT CHECKED | Native controls are used; no keyboard walk-through |

## E. Code

| # | Should not have | Verdict | Note |
| --- | --- | --- | --- |
| 71 | Type checking switched off | PASS | Strict mode |
| 72 | Silenced checks or untyped `any` | PASS | |
| 73 | Debug logging left in the web app | PASS | |
| 74 | Lint errors or warnings | PASS | |
| 75 | Dead code | FIXED | Two unused functions removed |
| 76 | Unused dependencies | PASS | |
| 77 | Components without tests | PASS | |
| 78 | Component files outside their own folder | PASS | |
| 79 | Very large files | OPEN | Twelve pass 300 lines |
| 80 | Copied blocks of code | OPEN | Loading rows and status lines repeat; small |
| 81 | Timers or listeners never cleared | PASS | |
| 82 | List positions used as keys for live data | PASS | Only placeholder and fixed rows |
| 83 | Raw HTML injection | PASS | |
| 84 | Server data copied into components where it can drift | PASS | The confirm dialog keeps the company on purpose |
| 85 | Players downloading the organizer console | FIXED | Loaded only for organizers |
| 86 | Game rules that depend on the database or network | PASS | |
| 87 | Web and server disagreeing on data shapes | PASS | One shared types package |
| 88 | Code formatting that nothing enforces | OPEN | Many files differ from the formatter's output; reformat after the event |

## F. Speed and network

| # | Should not have | Verdict | Note |
| --- | --- | --- | --- |
| 89 | An oversized download | PASS | Main script 436 kB, 142 kB compressed |
| 90 | Large responses sent uncompressed | FIXED | 5,000 trades: 1,434 kB to about 308 kB |
| 91 | Live messages sent uncompressed | OPEN | Tried and removed; see below |
| 92 | Polling where the server already pushes | PASS | |
| 93 | The whole order book resent on each change | OPEN | A few kB per update; acceptable at this size |
| 94 | Browser memory that grows without limit | OPEN | Every trade is kept for the chart |
| 95 | Server memory that grows without limit | PASS | |
| 96 | Queries with no upper bound | PASS | History is capped |
| 97 | One database round trip per order under load | PASS | Orders are saved in batches |
| 98 | Missing indexes on frequent queries | PASS | |
| 99 | Slow work that blocks the server | PASS | |
| 100 | Font weights loaded and never used | PASS | Two weights |
| 101 | Static files served without caching or compression | NOT CHECKED | Set by the host |
| 102 | Layout that jumps while loading | NOT CHECKED | Placeholders exist; movement not measured |
| 103 | No load test at event size | PARTLY | 60 teams locally; not yet from the host |

## G. Server and interface

| # | Should not have | Verdict | Note |
| --- | --- | --- | --- |
| 104 | Input trusted without server checks | PASS | |
| 105 | No limit on request size | PASS | |
| 106 | No limit on order rate | PASS | |
| 107 | Unlimited login attempts | PASS | |
| 108 | Internal errors sent to callers | PASS | |
| 109 | Responses that name the server framework | FIXED | |
| 110 | Any website allowed to call the server | PASS | |
| 111 | No health check | PASS | |
| 112 | A health check that restarts the server on a database blip | PASS | Deliberate; see below |
| 113 | A stray error that ends the server with work unsaved | FIXED | Saves first, then exits with a failure |
| 114 | No clean shutdown | PASS | |
| 115 | Two servers able to run one market | PASS | Database lock |
| 116 | A retried organizer action applied twice | PASS | |
| 117 | A resent order placed twice | OPEN | Orders carry no request id; the web app does not resend |
| 118 | Bad settings accepted at startup | PASS | |
| 119 | Bots using a different order path from players | PASS | |
| 120 | Logs with no levels or structure | OPEN | Plain console lines |
| 121 | An interface its users have no documentation for | OPEN | The participant manual is not written yet |

## H. Data

| # | Should not have | Verdict | Note |
| --- | --- | --- | --- |
| 122 | Success reported before the data is stored | OPEN | Known limit, chosen for speed |
| 123 | State lost on restart | OPEN | Halts and group invitations |
| 124 | A restart that does not restore books and balances | PASS | |
| 125 | Related changes that can half apply | PASS | |
| 126 | A retried save applied twice | PASS | |
| 127 | Schema changes made by hand | PASS | Migrations only |
| 128 | Tables readable through the database's public interface | PARTLY | The latest migration is not confirmed on the real database |
| 129 | Tests that write to the shared database | FIXED | Local test database; a remote one is refused |
| 130 | A backup that was never restored | OPEN | |
| 131 | Money stored as floating point | PASS | Decimal columns |

## I. Security

| # | Should not have | Verdict | Note |
| --- | --- | --- | --- |
| 132 | Secrets committed to the repository | PASS | Only example files are tracked |
| 133 | PINs stored in readable form | PASS | |
| 134 | Forged or unsigned logins accepted | PASS | |
| 135 | Identity taken from what the caller sends | PASS | From the signed login only |
| 136 | One team signed in twice | PASS | |
| 137 | A suspended team still able to act | PASS | |
| 138 | Dependencies with published advisories | OPEN | Two; the changelog says why neither is reachable |
| 139 | Script injection through team names | PASS | |
| 140 | Missing browser hardening headers | NOT CHECKED | |
| 141 | No security test of the deployed site | OPEN | Needs a tester engaged by the owner |

## J. Testing and operations

| # | Should not have | Verdict | Note |
| --- | --- | --- | --- |
| 142 | No automated checks on changes | FIXED | Workflow added; first run happens on push |
| 143 | A main branch that accepts direct pushes | OPEN | The owner sets this in the repository settings |
| 144 | Missing or failing tests | PASS | 829 server and 646 web tests pass; the load test is skipped by design |
| 145 | Tests that depend on delivery timing | OPEN | Some live-update tests |
| 146 | No written setup steps | PASS | |
| 147 | Documents out of step with the system | FIXED | |
| 148 | Unpinned tools or dependencies | PASS | |
| 149 | No way to stop the market in an emergency | PASS | Hard stop |
| 150 | No error monitoring or alerts | OPEN | |

## Why, five times

**A screen could go blank.** Why? One rendering error removed the whole page. Why the whole page?
Nothing caught it. Why not? Only working paths were tested. Why does it matter? The player cannot
trade and does not know their money is safe. Why keep it that way? No reason: the app now shows what
happened and offers a reload.

**Teams could be signed out during the last session.** Why? A login lasted 4 hours. Why 4? It was
longer than one round when chosen. Why is it short now? The event grew to three sessions, about 4
hours, plus the lobby. Why not sign in again? It would happen on the next reconnect, in the busiest
minutes. Why keep logins short at all? Suspension and the one-connection rule are enforced by the
server without it: now 12 hours.

**A server error could lose confirmed orders.** Why? Orders are confirmed before they are saved. Why?
Saving first made every order wait for the database. Why lose them on an error? The process ended at
once. Why not save first? Only a normal stop did. Why? No reason: an unhandled error now saves what is
waiting, then exits so the host restarts it.

**Live messages were not compressed, and still are not.** Why compress? The order book goes to every
screen after each order. Why does that matter? Venue Wi-Fi. How much is it? About 5 kB a second for
each screen in the local simulation. Why change anything for that? There is little reason. Why not
keep it anyway? It delayed delivery enough to break live-update tests. Removed.

**The health check ignores the database.** Why should it check it? To notice an outage. Why notice it
there? The host restarts a failing server. Would a restart help? No: it would lose the orders waiting
to be saved. Kept as it is; the organizer console shows the number waiting instead.

## Open items, in the order to take them

1. Full dry run, backup restore and venue network test on the deployed system.
2. Load test from the host, against the real database region.
3. Apply the latest migration to the real database.
4. Block direct pushes to `main`.
5. Error alerts for the event day.
6. Write the participant manual, and add a request id to orders before scripts are allowed.
7. Owner decision: keep or drop the hold on a company while its last order is saving.
8. Persist halts and group invitations.

Large files, repeated markup and the whole-book updates are left alone: splitting or rewriting them
close to the event adds risk and changes nothing a player sees.
