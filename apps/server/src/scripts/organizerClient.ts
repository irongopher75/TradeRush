import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { io, type Socket } from "socket.io-client";
import {
  INTEREST_RATE,
  LOAN_LIMIT,
  MANUAL_HALT_MAX_MINUTES,
  SHORT_LIMIT,
  type AdminResult,
  type AdminSplitPayload,
  type BotsPayload,
  type BreakPayload,
  type Company,
  type DividendPayload,
  type HaltPayload,
  type InterestPayload,
  type MarginSwitchPayload,
  type PostFeedPayload,
  type FeatureKey,
  type RoundClosePayload,
  type RoundExtendPayload,
  type RoundOverridePayload,
  type RoundSkipPayload,
  type RoundStartPayload,
  CLOSE_WORD,
  OVERRIDE_WORD,
  SKIP_WORD,
  type Session,
} from "@trade-rush/shared";
import { AI_MODES, type AiMode, type AiUsageSummary } from "@trade-rush/shared";
import { ask, confirm } from "./prompt.js";

type OrganizerEvent =
  | "admin:news"
  | "admin:rumour"
  | "admin:dividend"
  | "admin:margin"
  | "admin:halt"
  | "admin:interest"
  | "admin:bots"
  | "admin:break"
  | "admin:split"
  | "round:start"
  | "round:pause"
  | "round:resume"
  | "round:skip"
  | "round:extend"
  | "round:override"
  | "round:close";
type OrganizerPayload =
  | PostFeedPayload
  | DividendPayload
  | MarginSwitchPayload
  | HaltPayload
  | InterestPayload
  | BotsPayload
  | BreakPayload
  | AdminSplitPayload
  | RoundStartPayload
  | RoundSkipPayload
  | RoundExtendPayload
  | RoundOverridePayload
  | RoundClosePayload;

const ACK_TIMEOUT_MS = 15_000;
const RETRY_DELAY_MS = 2_000;
/** Further tries after the first, each with the same request id. */
const RETRIES = 2;
const UNKNOWN = "Unknown. Check the feed before trying again.";

const unreachable = (serverUrl: string) => `Could not reach the server at ${serverUrl}.`;

/** Never takes the server address from config/env.ts: that file needs the server's secrets. */
export const serverUrl = (): string => process.env.SERVER_URL ?? "http://localhost:4000";

async function call<T>(url: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new Error(unreachable(new URL(url).origin));
  }
  const body = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) throw new Error(body.error ?? "The server refused the request.");
  return body as T;
}

/** Throws the server's own message for a wrong name or passphrase. */
export async function login(url: string, name: string, passphrase: string): Promise<{ token: string }> {
  const { token } = await call<Session>(`${url}/api/auth/organizer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, passphrase }),
  });
  return { token };
}

function connect(url: string, token: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = io(url, { auth: { token }, forceNew: true, reconnection: false });
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", (error) => {
      socket.close();
      reject(new Error(error.message === "unauthorized" ? "The server did not accept this login. Log in again." : unreachable(url)));
    });
  });
}

/**
 * Sends one organizer event and returns the server's answer. With no answer in time it connects
 * again and resends the same payload, so the same request id: the server answers a repeat with
 * the original result instead of acting twice. A refusal comes back as a result, not a throw.
 */
export async function send(
  url: string,
  token: string,
  event: OrganizerEvent,
  payload: OrganizerPayload,
  { ackTimeoutMs = ACK_TIMEOUT_MS, retryDelayMs = RETRY_DELAY_MS } = {},
): Promise<AdminResult> {
  let sent = false;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    let socket: Socket | undefined;
    try {
      socket = await connect(url, token);
      sent = true;
      return await socket.timeout(ackTimeoutMs).emitWithAck(event, payload);
    } catch (error) {
      // Before anything was sent, a connection failure is a plain refusal, not an unknown outcome.
      if (!sent) throw error;
    } finally {
      socket?.close();
    }
  }
  throw new Error(UNKNOWN);
}

/** Runs a tool: its refusals are printed plainly and make the exit code non-zero. */
export async function runTool(main: () => Promise<void>): Promise<void> {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "The command failed.");
    process.exitCode = 1;
  }
}

async function authenticate(): Promise<{ url: string; token: string }> {
  const url = serverUrl();
  const name = process.env.ORGANIZER_NAME ?? (await ask("Organizer name: "));
  const passphrase = process.env.ORGANIZER_PASSPHRASE ?? (await ask("Passphrase: ", true));
  return { url, ...(await login(url, name, passphrase)) };
}

async function findCompany(url: string, token: string, symbol: string): Promise<Company> {
  const companies = await call<Company[]>(`${url}/api/companies`, { headers: { Authorization: `Bearer ${token}` } });
  const company = companies.find((candidate) => candidate.symbol.toLowerCase() === symbol.toLowerCase());
  if (!company) throw new Error(`No company has the symbol "${symbol}".`);
  return company;
}

/** Prints `done` for a success; a refusal throws so the tool exits non-zero. */
function report(result: AdminResult, done: string): void {
  if (!result.ok) throw new Error(result.error);
  console.log(done);
}

const money = (amount: number) => `₹${amount.toFixed(2)}`;

/** news:post and rumour:post: `"<headline>" [--company SYM] [--body "<text>"]`. */
export async function postFeed(event: "admin:news" | "admin:rumour", args: string[]): Promise<void> {
  const label = event === "admin:news" ? "news" : "rumour";
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { company: { type: "string" }, body: { type: "string" } },
  });
  const [headline] = positionals;
  if (!headline || positionals.length > 1) {
    throw new Error(`Usage: pnpm ${label}:post "<headline>" [--company SYM] [--body "<text>"]`);
  }
  const { url, token } = await authenticate();
  const company = values.company ? await findCompany(url, token, values.company) : undefined;
  console.log(`Type:     ${label}`);
  console.log(`Company:  ${company ? `${company.symbol} (${company.name})` : "none"}`);
  console.log(`Headline: ${headline}`);
  if (values.body !== undefined) console.log(`Body:     ${values.body}`);
  if (!(await confirm("Send this?"))) throw new Error("Not sent.");
  const payload: PostFeedPayload = {
    requestId: randomUUID(),
    headline,
    ...(company ? { stockId: company.id } : {}),
    ...(values.body === undefined ? {} : { body: values.body }),
  };
  report(await send(url, token, event, payload), `Posted ${label}: "${headline}"`);
}

/** dividend:pay: `<SYM> <amountPerShare>`. Typing the symbol is the confirmation, as there is no undo. */
export async function payDividend(args: string[]): Promise<void> {
  const [symbol, amount, ...extra] = args;
  const perShare = Number(amount);
  if (!symbol || !amount || extra.length > 0 || !Number.isFinite(perShare)) {
    throw new Error("Usage: pnpm dividend:pay <SYM> <amountPerShare>");
  }
  const { url, token } = await authenticate();
  const company = await findCompany(url, token, symbol);
  const payload: DividendPayload = { requestId: randomUUID(), stockId: company.id, perShare };
  const preview = await send(url, token, "admin:dividend", { ...payload, preview: true });
  if (!preview.ok) throw new Error(preview.error);
  if (!("preview" in preview)) throw new Error("The server's answer was not understood.");
  const { holders, total, shorts, charged } = preview.preview;
  console.log(`Company:    ${company.symbol} (${company.name})`);
  console.log(`Per share:  ${money(perShare)}`);
  console.log(`Holders:    ${holders}`);
  console.log(`Total paid: ${money(total)}`);
  // Short positions pay the dividend: from free cash, the rest added to their debt.
  if (shorts > 0) console.log(`Shorts:     ${shorts}, charged ${money(charged)}`);
  console.log("This pays real simulated cash and cannot be undone.");
  if ((await ask(`Type ${company.symbol} to pay: `)).trim() !== company.symbol) throw new Error("Not sent.");
  report(await send(url, token, "admin:dividend", payload), `Paid ${money(perShare)} per share to ${holders} holders (${money(total)}).`);
}

/** Shows what will happen, asks, then sends once (the same request id on a retry) and prints the answer. */
async function confirmAndSend(url: string, token: string, event: OrganizerEvent, payload: OrganizerPayload, shown: string): Promise<void> {
  console.log(shown);
  if (!(await confirm("Send this?"))) throw new Error("Not sent.");
  const result = await send(url, token, event, payload);
  if (result.ok && !("done" in result)) throw new Error("The server's answer was not understood.");
  report(result, result.ok && "done" in result ? result.done : "");
}

const rupees = (amount: number) => `₹${amount.toLocaleString("en-IN")}`;

/** margin:set: `on|off`. */
export async function setMargin(args: string[]): Promise<void> {
  const [word, ...extra] = args;
  if ((word !== "on" && word !== "off") || extra.length > 0) throw new Error("Usage: pnpm margin:set on|off");
  const { url, token } = await authenticate();
  const on = word === "on";
  const shown = on
    ? `Margin trading: ON — teams may borrow up to ${rupees(LOAN_LIMIT)} and short up to ${rupees(SHORT_LIMIT)}.`
    : "Margin trading: OFF — no new loans or short sales; repaying, covering and margin calls still work.";
  await confirmAndSend(url, token, "admin:margin", { requestId: randomUUID(), on }, shown);
}

/** bots:set: `on|off`. */
export async function setBots(args: string[]): Promise<void> {
  const [word, ...extra] = args;
  if ((word !== "on" && word !== "off") || extra.length > 0) throw new Error("Usage: pnpm bots:set on|off");
  const { url, token } = await authenticate();
  const on = word === "on";
  const shown = on
    ? "Market bots: ON — both trade again through the same order path as teams."
    : "Market bots: OFF — both stop trading and their waiting orders are cancelled.";
  const payload: BotsPayload = { requestId: randomUUID(), on };
  await confirmAndSend(url, token, "admin:bots", payload, shown);
}

/** break:start and break:end: no arguments. Orders stop everywhere until the break ends; halts are untouched. */
export async function setBreak(on: boolean, args: string[]): Promise<void> {
  if (args.length > 0) throw new Error(`Usage: pnpm break:${on ? "start" : "end"}`);
  const { url, token } = await authenticate();
  const shown = on
    ? "Start a market break: every new order is refused, from teams, bots and margin calls. Cancels, loans and repayments still work."
    : "End the market break: orders are accepted again. Halts stay as they are.";
  const payload: BreakPayload = { requestId: randomUUID(), on };
  await confirmAndSend(url, token, "admin:break", payload, shown);
}

/** team:split: `"<team name>"`. Dissolves the group that team is in, for a captain who is missing or unwilling. */
export async function splitTeam(args: string[]): Promise<void> {
  const [teamName, ...extra] = args;
  if (!teamName?.trim() || extra.length > 0) throw new Error('Usage: pnpm team:split "<team name>"');
  const { url, token } = await authenticate();
  const shown = `Split the group ${teamName.trim()} is in: its open orders are cancelled and each member gets back its share of the group's cash, shares and debt. Only during a break.`;
  const payload: AdminSplitPayload = { requestId: randomUUID(), teamName };
  await confirmAndSend(url, token, "admin:split", payload, shown);
}

/** `SYM` or `all`, checked against the server's companies before anything is sent. */
async function target(url: string, token: string, symbol: string): Promise<{ stockId?: string; what: string }> {
  if (symbol.toLowerCase() === "all") return { what: "all companies" };
  const company = await findCompany(url, token, symbol);
  return { stockId: company.id, what: `${company.symbol} (${company.name})` };
}

/** market:halt: `<SYM|all> [minutes]`; no minutes halts until resumed. */
export async function haltMarket(args: string[]): Promise<void> {
  const [symbol, minutesText, ...extra] = args;
  const minutes = minutesText === undefined ? undefined : Number(minutesText);
  if (!symbol || extra.length > 0 || (minutes !== undefined && (!Number.isInteger(minutes) || minutes < 1 || minutes > MANUAL_HALT_MAX_MINUTES))) {
    throw new Error("Usage: pnpm market:halt <SYM|all> [minutes]");
  }
  const { url, token } = await authenticate();
  const { stockId, what } = await target(url, token, symbol);
  const length = minutes === undefined ? "until resumed" : `for ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const payload: HaltPayload = { requestId: randomUUID(), action: "halt", ...(stockId ? { stockId } : {}), ...(minutes === undefined ? {} : { minutes }) };
  await confirmAndSend(url, token, "admin:halt", payload, `Halt ${what} ${length}.`);
}

/** market:resume: `<SYM|all>`. */
export async function resumeMarket(args: string[]): Promise<void> {
  const [symbol, ...extra] = args;
  if (!symbol || extra.length > 0) throw new Error("Usage: pnpm market:resume <SYM|all>");
  const { url, token } = await authenticate();
  const { stockId, what } = await target(url, token, symbol);
  const payload: HaltPayload = { requestId: randomUUID(), action: "resume", ...(stockId ? { stockId } : {}) };
  await confirmAndSend(url, token, "admin:halt", payload, `Resume ${what}.`);
}

/** bank:interest: no arguments. Previews, then typing INTEREST is the confirmation, as there is no undo. */
export async function chargeInterest(args: string[]): Promise<void> {
  if (args.length > 0) throw new Error("Usage: pnpm bank:interest");
  const { url, token } = await authenticate();
  const payload: InterestPayload = { requestId: randomUUID() };
  const preview = await send(url, token, "admin:interest", { ...payload, preview: true });
  if (!preview.ok) throw new Error(preview.error);
  if (!("interest" in preview)) throw new Error("The server's answer was not understood.");
  const { debtors, total } = preview.interest;
  console.log(`Debtors: ${debtors}, interest ${money(total)} (${Math.round(INTEREST_RATE * 100)}%)`);
  console.log("This adds to each team's debt and cannot be undone.");
  if ((await ask("Type INTEREST to charge: ")).trim() !== "INTEREST") throw new Error("Not sent.");
  const result = await send(url, token, "admin:interest", payload);
  report(result, result.ok && "done" in result ? result.done : "");
}

/** round:start, round:pause and round:resume: no arguments. */
export async function roundControl(action: "start" | "pause" | "resume", args: string[]): Promise<void> {
  if (args.length > 0) throw new Error(`Usage: pnpm round:${action}`);
  const { url, token } = await authenticate();
  const shown = {
    start: "Start the round: Session 1, block 1 begins and the market bots come on. The market must be open.",
    pause: "Pause the round: the clock stops with its time kept. The market stays as it is.",
    resume: "Resume the round: the clock continues from the time left.",
  }[action];
  await confirmAndSend(url, token, `round:${action}`, { requestId: randomUUID() }, shown);
}

/** As `confirmAndSend`, for the steps that cannot be taken back: typing the word is the confirmation. */
async function typeAndSend(
  url: string,
  token: string,
  event: OrganizerEvent,
  payload: RoundSkipPayload | RoundOverridePayload | RoundClosePayload,
  shown: string,
): Promise<void> {
  console.log(shown);
  if ((await ask(`Type ${payload.word} to confirm: `)).trim() !== payload.word) throw new Error("Not sent.");
  const result = await send(url, token, event, payload);
  report(result, result.ok && "done" in result ? result.done : "");
}

/** round:skip: no arguments. Typing SKIP is the confirmation. */
export async function skipStep(args: string[]): Promise<void> {
  if (args.length > 0) throw new Error("Usage: pnpm round:skip");
  const { url, token } = await authenticate();
  const payload: RoundSkipPayload = { requestId: randomUUID(), word: SKIP_WORD };
  await typeAndSend(url, token, "round:skip", payload, "Skip to the next step now. Its effects (breaks, unlocks, margin) happen at once.");
}

/** round:extend: `<minutes>`. */
export async function extendStep(args: string[]): Promise<void> {
  const [text, ...extra] = args;
  const minutes = Number(text);
  if (!text || extra.length > 0 || !Number.isFinite(minutes) || minutes <= 0) throw new Error("Usage: pnpm round:extend <minutes>");
  const { url, token } = await authenticate();
  const payload: RoundExtendPayload = { requestId: randomUUID(), minutes };
  await confirmAndSend(url, token, "round:extend", payload, `Add ${minutes} minute${minutes === 1 ? "" : "s"} to the current step.`);
}

/** round:close: no arguments. Typing CLOSE is the confirmation, as the bell cannot be undone. */
export async function closeRound(args: string[]): Promise<void> {
  if (args.length > 0) throw new Error("Usage: pnpm round:close");
  const { url, token } = await authenticate();
  const payload: RoundClosePayload = { requestId: randomUUID(), word: CLOSE_WORD };
  await typeAndSend(url, token, "round:close", payload, "Ring the closing bell now: the market goes on a break for good and cannot be reopened.");
}

const FEATURES: FeatureKey[] = ["rumours", "dividends", "loans", "shorting", "mergers"];

/** round:override: `<feature> on|off`. Needs the server's ROUND_OVERRIDE_ENABLED switch; typing OVERRIDE is the confirmation. */
export async function overrideFeature(args: string[]): Promise<void> {
  const [feature, word, ...extra] = args;
  if (!FEATURES.includes(feature as FeatureKey) || (word !== "on" && word !== "off") || extra.length > 0) {
    throw new Error(`Usage: pnpm round:override <${FEATURES.join("|")}> on|off`);
  }
  const { url, token } = await authenticate();
  const on = word === "on";
  const payload: RoundOverridePayload = { requestId: randomUUID(), feature: feature as FeatureKey, on, word: OVERRIDE_WORD };
  const shown = `Override: ${feature} ${on ? "opened ahead of its session" : "back to its session"} until the next session starts.`;
  await typeAndSend(url, token, "round:override", payload, shown);
}

const showUsage = (usage: AiUsageSummary): string =>
  `AI advisor: ${usage.mode.toUpperCase()}, round ${usage.round}, ${usage.sessions} windows opened, ${usage.tokensUsed} of ${usage.tokenCap} event tokens used.`;

/** ai:set: `off|dummy|live`. Teams' windows and token counts are kept whatever the mode. */
export async function setAi(args: string[]): Promise<void> {
  const [word, ...extra] = args;
  if (!AI_MODES.includes(word as AiMode) || extra.length > 0) throw new Error(`Usage: pnpm ai:set ${AI_MODES.join("|")}`);
  const { url, token } = await authenticate();
  console.log(`AI advisor: switch to ${word?.toUpperCase()}. ${word === "off" ? "Teams cannot ask until it is switched on again." : "Teams may start and use their window for this round."}`);
  if (!(await confirm("Send this?"))) throw new Error("Not sent.");
  const usage = await call<AiUsageSummary>(`${url}/api/ai/admin/mode`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ mode: word }),
  });
  console.log(showUsage(usage));
}

/** ai:status: the mode and the event-wide token use. */
export async function aiStatus(args: string[]): Promise<void> {
  if (args.length > 0) throw new Error("Usage: pnpm ai:status");
  const { url, token } = await authenticate();
  console.log(showUsage(await call<AiUsageSummary>(`${url}/api/ai/admin/usage`, { headers: { Authorization: `Bearer ${token}` } })));
}
