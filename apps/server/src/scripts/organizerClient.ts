import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { io, type Socket } from "socket.io-client";
import type { AdminResult, Company, DividendPayload, PostFeedPayload, Session } from "@trade-rush/shared";
import { ask, confirm } from "./prompt.js";

type OrganizerEvent = "admin:news" | "admin:rumour" | "admin:dividend";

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
  payload: PostFeedPayload | DividendPayload,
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
  if (shorts > 0) console.log(`Shorts:     ${shorts}, charged ₹${money(charged)}`);
  console.log("This pays real simulated cash and cannot be undone.");
  if ((await ask(`Type ${company.symbol} to pay: `)).trim() !== company.symbol) throw new Error("Not sent.");
  report(await send(url, token, "admin:dividend", payload), `Paid ${money(perShare)} per share to ${holders} holders (${money(total)}).`);
}
