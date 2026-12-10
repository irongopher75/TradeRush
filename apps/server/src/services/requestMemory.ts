import { parseRequestId } from "../domain/market/news.js";

/** Organizer requests remembered, so a retry of one of these is answered rather than acted on again. */
export const REMEMBERED_REQUESTS = 200;

/** By request kind and id, in arrival order: what the first request with that id answered. */
export class RequestMemory {
  private answered = new Map<string, object>();

  constructor(private limit = REMEMBERED_REQUESTS) {}

  /**
   * Runs `act` unless a request of this kind with the same id has already succeeded, in which case
   * its first answer is returned. Looked up before anything is checked, so a retry gets the first
   * answer even if the same request would now be refused. A refusal is not remembered.
   */
  once<T extends object>(kind: string, payload: unknown, act: (requestId: string) => T): T & { fresh: boolean } {
    const requestId = parseRequestId(payload);
    const key = `${kind}:${requestId}`;
    const first = this.answered.get(key) as T | undefined;
    if (first) return { ...first, fresh: false };
    const answer = act(requestId);
    this.remember(key, answer);
    return { ...answer, fresh: true };
  }

  /** `key` is `${kind}:${requestId}`. The oldest is forgotten past the limit. */
  remember(key: string, answer: object): void {
    this.answered.set(key, answer);
    if (this.answered.size > this.limit) this.answered.delete(this.answered.keys().next().value!);
  }
}
