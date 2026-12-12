import type { AdminResult } from "@trade-rush/shared";
import { ADMIN_LOST } from "../../lib/socketClient";

/** "lost": sent, but no answer came, so the server may or may not have acted. */
export type AnswerTone = "done" | "refused" | "lost";

export interface Answer {
  tone: AnswerTone;
  text: string;
}

export const OFFLINE = "You are offline. Nothing can be sent until the console reconnects.";
export const LOST = "This could not be confirmed, check the state before sending it again.";

/** The server's answer as the console shows it. `done` words a success that carries no text of its own. */
export function answerOf(result: AdminResult, done?: string): Answer {
  if (!result.ok) {
    return result.error === ADMIN_LOST ? { tone: "lost", text: LOST } : { tone: "refused", text: result.error };
  }
  return { tone: "done", text: "done" in result ? result.done : (done ?? "Done.") };
}
