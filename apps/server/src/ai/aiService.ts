import { randomUUID } from "node:crypto";
import {
  AI_HISTORY_MESSAGES,
  AI_MIN_GAP_MS,
  AI_PROMPT_MAX,
  AI_REPLY_MAX_TOKENS,
  AI_TOKEN_BUDGET,
  AI_WINDOW_MS,
  type AiAskResponse,
  type AiEndReason,
  type AiMessageView,
  type AiMode,
  type AiStatus,
  type AiUsageSummary,
} from "@trade-rush/shared";
import { ProviderError, type AiProvider } from "./providers/types.js";
import { estimateTokens } from "./tokens.js";

/** A refusal whose message is safe to show the caller. */
export class AiRejected extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 409 | 429 | 502 | 503,
    message: string,
  ) {
    super(message);
  }
}

export interface StoredSession {
  id: string;
  round: number;
  ledgerId: string;
  startedAt: number;
  endsAt: number;
  tokenBudget: number;
  tokensUsed: number;
  endReason?: AiEndReason | undefined;
}

export interface StoredMessage extends AiMessageView {
  sessionId: string;
  inputTokens: number;
  outputTokens: number;
}

/** What the service needs saved. Saves are absolute, so a repeat after a failure is harmless. */
export interface AiRepo {
  loadAll(): Promise<{ sessions: StoredSession[]; messages: StoredMessage[] }>;
  saveSession(session: StoredSession): Promise<void>;
  saveMessages(messages: StoredMessage[]): Promise<void>;
  readMode(): Promise<AiMode>;
  saveMode(mode: AiMode): Promise<void>;
}

export interface RoundInfo {
  session: number | null;
  open: boolean;
}

export interface AiDeps {
  repo: AiRepo;
  /** The provider for a mode, or undefined when it is not set up. */
  providerFor: (mode: AiMode) => AiProvider | undefined;
  /** The ledger a team trades under: its own, or its group's. */
  ledgerOf: (entityId: string) => string;
  /**
   * Which round's allowance applies now: the event's session, or null before the round starts.
   * `open` is true while the clock is running or paused: only then may a new window start.
   */
  round: () => RoundInfo;
  /** The system prompt and the ledger's own market picture, as text. */
  context: (ledgerId: string) => { system: string; data: string };
  /** Tokens all teams together may spend in the event. */
  eventTokenCap: number;
  now?: () => number;
}

interface Live extends StoredSession {
  messages: StoredMessage[];
  inFlight: boolean;
  lastAskAt: number;
}

const BUSY = "Your advisor is still answering the last question.";
const OFF = "The AI advisor is switched off.";
const NOT_RUNNING = "The advisor is available while the event is running.";

/**
 * The AI advisor's rules. One window per ledger (a solo team, or a group) per round: 20 minutes from
 * the first click and a token budget, whichever runs out first. This server is the only clock and
 * the only counter; there is one server, so the state is kept in memory and saved after each change.
 * A ledger asks one question at a time, so its own spending cannot race; the event cap is checked
 * against what other ledgers have reserved too.
 */
export class AiService {
  private mode: AiMode = "off";
  private readonly sessions = new Map<string, Live>();
  private eventUsed = 0;
  private reserved = 0;
  private readonly now: () => number;

  constructor(private readonly deps: AiDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** At boot: the saved mode, and every session, so a restart does not hand out new time or tokens. */
  async hydrate(): Promise<void> {
    this.mode = await this.deps.repo.readMode();
    const { sessions, messages } = await this.deps.repo.loadAll();
    for (const stored of sessions) {
      const own = messages.filter((message) => message.sessionId === stored.id).sort((a, b) => a.at - b.at);
      this.sessions.set(key(stored.round, stored.ledgerId), { ...stored, messages: own, inFlight: false, lastAskAt: 0 });
      this.eventUsed += stored.tokensUsed;
    }
  }

  get currentMode(): AiMode {
    return this.mode;
  }

  /** Organizer only (the caller checks the role). Refuses a mode the environment cannot serve. */
  async setMode(mode: AiMode): Promise<AiMode> {
    if (mode !== "off" && !this.deps.providerFor(mode)) {
      throw new AiRejected(409, `The ${mode} advisor is not set up in the server's environment.`);
    }
    await this.deps.repo.saveMode(mode);
    this.mode = mode;
    return mode;
  }

  async usage(): Promise<AiUsageSummary> {
    return {
      mode: this.mode,
      round: this.deps.round().session ?? 0,
      sessions: this.sessions.size,
      tokensUsed: this.eventUsed,
      tokenCap: this.deps.eventTokenCap,
    };
  }

  async status(entityId: string): Promise<AiStatus> {
    return this.view(this.deps.round().session, this.deps.ledgerOf(entityId));
  }

  /** Opens this round's window for the team's ledger. Starting twice returns the window that is running. */
  async start(entityId: string): Promise<AiStatus> {
    this.assertOn();
    const { session: round, open } = this.deps.round();
    const ledgerId = this.deps.ledgerOf(entityId);
    if (round === null) throw new AiRejected(409, NOT_RUNNING);
    const existing = this.sessions.get(key(round, ledgerId));
    if (existing) return this.view(round, ledgerId);
    if (!open) throw new AiRejected(409, NOT_RUNNING);
    const startedAt = this.now();
    const session: Live = {
      id: randomUUID(),
      round,
      ledgerId,
      startedAt,
      endsAt: startedAt + AI_WINDOW_MS,
      tokenBudget: AI_TOKEN_BUDGET,
      tokensUsed: 0,
      messages: [],
      inFlight: false,
      lastAskAt: 0,
    };
    this.sessions.set(key(round, ledgerId), session);
    await this.persist(session);
    return this.view(round, ledgerId);
  }

  async ask(entityId: string, teamName: string, rawPrompt: unknown): Promise<AiAskResponse> {
    this.assertOn();
    const prompt = parsePrompt(rawPrompt);
    const { session: round } = this.deps.round();
    if (round === null) throw new AiRejected(409, NOT_RUNNING);
    const ledgerId = this.deps.ledgerOf(entityId);
    const session = this.sessions.get(key(round, ledgerId));
    if (!session) throw new AiRejected(409, "Start the advisor for this round first.");
    this.closeIfOver(session);
    if (session.endReason) throw new AiRejected(409, endedMessage(session.endReason));
    if (session.inFlight) throw new AiRejected(429, BUSY);
    const wait = session.lastAskAt + AI_MIN_GAP_MS - this.now();
    if (wait > 0) throw new AiRejected(429, `Wait ${Math.ceil(wait / 1000)} seconds before the next question.`);
    const provider = this.deps.providerFor(this.mode);
    if (!provider) throw new AiRejected(503, OFF);

    const { system, data } = this.deps.context(ledgerId);
    const history = session.messages.slice(-AI_HISTORY_MESSAGES).map(({ role, content }) => ({ role, content }));
    const withData = `${data}\n\nQuestion from team ${teamName}:\n${prompt}`;
    const messages = [...history, { role: "user" as const, content: withData }];
    const inputEstimate = estimateTokens(system + messages.map((message) => message.content).join(""));
    const left = session.tokenBudget - session.tokensUsed;
    // Not enough left to read the question and say anything useful: the allowance is spent.
    if (left - inputEstimate < MIN_REPLY_TOKENS) {
      this.end(session, "tokens");
      await this.persist(session);
      throw new AiRejected(409, endedMessage("tokens"));
    }
    const maxTokens = Math.min(AI_REPLY_MAX_TOKENS, left - inputEstimate);
    const reserve = inputEstimate + maxTokens;
    if (this.eventUsed + this.reserved + reserve > this.deps.eventTokenCap) {
      throw new AiRejected(503, "The advisor has reached its limit for this event.");
    }

    session.inFlight = true;
    session.lastAskAt = this.now();
    this.reserved += reserve;
    let result;
    try {
      result = await provider.ask({ system, messages, maxTokens });
    } catch (error) {
      // Not charged for a reply that never came.
      if (error instanceof ProviderError) throw new AiRejected(error.kind === "rate_limited" ? 429 : 502, error.message);
      console.error("AI request failed:", error instanceof Error ? error.name : "unknown");
      throw new AiRejected(502, "The advisor could not answer. Try again.");
    } finally {
      this.reserved -= reserve;
      session.inFlight = false;
    }

    const charged = result.inputTokens + result.outputTokens;
    session.tokensUsed += charged;
    this.eventUsed += charged;
    const at = this.now();
    const asked: StoredMessage = {
      id: randomUUID(), sessionId: session.id, role: "user", content: prompt, by: teamName, at,
      inputTokens: result.inputTokens, outputTokens: 0,
    };
    const answered: StoredMessage = {
      id: randomUUID(), sessionId: session.id, role: "assistant", content: result.text, at: at + 1,
      inputTokens: 0, outputTokens: result.outputTokens,
    };
    session.messages.push(asked, answered);
    this.closeIfOver(session);
    if (!session.endReason && session.tokenBudget - session.tokensUsed < MIN_REPLY_TOKENS) this.end(session, "tokens");
    // The reply is returned even if the save fails: memory is right, and the next save catches up.
    await this.persist(session, [asked, answered]);
    return { reply: toView(answered), status: this.view(round, ledgerId) };
  }

  private assertOn(): void {
    if (this.mode === "off") throw new AiRejected(503, OFF);
  }

  private closeIfOver(session: Live): void {
    if (session.endReason) return;
    if (this.now() >= session.endsAt) this.end(session, "time");
    else if (session.tokenBudget - session.tokensUsed < MIN_REPLY_TOKENS) this.end(session, "tokens");
  }

  private end(session: Live, reason: AiEndReason): void {
    session.endReason ??= reason;
  }

  private async persist(session: Live, messages: StoredMessage[] = []): Promise<void> {
    const stored: StoredSession = {
      id: session.id,
      round: session.round,
      ledgerId: session.ledgerId,
      startedAt: session.startedAt,
      endsAt: session.endsAt,
      tokenBudget: session.tokenBudget,
      tokensUsed: session.tokensUsed,
      endReason: session.endReason,
    };
    try {
      await this.deps.repo.saveSession(stored);
      if (messages.length > 0) await this.deps.repo.saveMessages(messages);
    } catch (error) {
      console.error("Saving the AI session failed:", error instanceof Error ? error.name : "unknown");
    }
  }

  private view(round: number | null, ledgerId: string): AiStatus {
    const serverNow = this.now();
    const base = { mode: this.mode, round: round ?? 0, serverNow, tokenBudget: AI_TOKEN_BUDGET };
    if (this.mode === "off") return { ...base, phase: "off", tokensLeft: 0, messages: [] };
    if (round === null) return { ...base, phase: "waiting", tokensLeft: 0, messages: [] };
    const session = this.sessions.get(key(round, ledgerId));
    if (!session) {
      // Event over and no window ever opened: nothing to start.
      return { ...base, phase: this.deps.round().open ? "not_started" : "waiting", tokensLeft: AI_TOKEN_BUDGET, messages: [] };
    }
    this.closeIfOver(session);
    const common = {
      ...base,
      tokenBudget: session.tokenBudget,
      tokensLeft: Math.max(0, session.tokenBudget - session.tokensUsed),
      messages: session.messages.map(toView),
    };
    if (session.endReason) return { ...common, phase: "ended", endReason: session.endReason };
    return { ...common, phase: "active", endsAt: session.endsAt };
  }
}

/** Below this the allowance counts as spent: there is no room for a useful reply. */
export const MIN_REPLY_TOKENS = 100;

const key = (round: number, ledgerId: string): string => `${round}:${ledgerId}`;

const toView = ({ id, role, content, by, at }: StoredMessage): AiMessageView => ({ id, role, content, ...(by && { by }), at });

function parsePrompt(value: unknown): string {
  if (typeof value !== "string") throw new AiRejected(400, "Write a question first.");
  const prompt = value.trim();
  if (prompt === "") throw new AiRejected(400, "Write a question first.");
  if (Array.from(prompt).length > AI_PROMPT_MAX) throw new AiRejected(400, `Keep the question under ${AI_PROMPT_MAX} characters.`);
  return prompt;
}

function endedMessage(reason: AiEndReason): string {
  return reason === "time"
    ? "This round's 20 minutes with the advisor are over. A new window opens next round."
    : "This round's token allowance is used up. A new one opens next round.";
}
