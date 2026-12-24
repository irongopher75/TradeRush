/** Rules and shapes of the AI advisor. The server enforces them; the web shows them. */

/** One window per team or group per round, from the first click. The clock never pauses. */
export const AI_WINDOW_MS = 20 * 60_000;
/** Input plus output tokens one window may spend. */
export const AI_TOKEN_BUDGET = 30_000;
/** The most a single reply may use. */
export const AI_REPLY_MAX_TOKENS = 600;
/** How many earlier messages are sent with each question. */
export const AI_HISTORY_MESSAGES = 6;
export const AI_PROMPT_MAX = 500;
/** The least time between two questions of one team or group. */
export const AI_MIN_GAP_MS = 3_000;

export const AI_MODES = ["off", "dummy", "live"] as const;
export type AiMode = (typeof AI_MODES)[number];

/** "waiting": the event has not started or has ended, so no new window can open. */
export type AiPhase = "off" | "waiting" | "not_started" | "active" | "ended";
export type AiEndReason = "time" | "tokens";

export interface AiMessageView {
  id: string;
  role: "user" | "assistant";
  content: string;
  /** The team that asked, for a group's shared chat. */
  by?: string;
  at: number;
}

export interface AiStatus {
  mode: AiMode;
  phase: AiPhase;
  /** Which round's allowance this is (the event's session, 1 to 3; 0 before it starts). */
  round: number;
  endReason?: AiEndReason;
  /** Server time the window closes, while active. */
  endsAt?: number;
  /** The server's clock, so the countdown does not depend on the device's. */
  serverNow: number;
  tokenBudget: number;
  tokensLeft: number;
  messages: AiMessageView[];
}

export interface AiAskRequest {
  prompt: string;
}

export interface AiAskResponse {
  reply: AiMessageView;
  status: AiStatus;
}

export interface AiModeRequest {
  mode: AiMode;
}

export interface AiUsageSummary {
  mode: AiMode;
  round: number;
  sessions: number;
  tokensUsed: number;
  tokenCap: number;
}
