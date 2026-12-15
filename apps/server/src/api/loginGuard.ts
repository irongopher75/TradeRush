import type { Request, RequestHandler } from "express";
import { RateLimiter } from "../domain/engine/rateLimiter.js";
import { AuthError, parseName } from "../services/authService.js";

/** Wrong PINs allowed per account (or per organizer address) in each window. */
export const LOGIN_FAILURES_MAX = 5;
export const LOGIN_FAILURES_WINDOW_MS = 60_000;
export const TOO_MANY_LOGINS = "Too many wrong attempts. Wait a minute and try again.";

/** Who a failed attempt counts against: the team named, so one venue address never locks out the room. */
export type GuardKey = (req: Request) => string;

export const teamKey: GuardKey = (req) => {
  try {
    return `team:${parseName((req.body as { teamName?: unknown } | undefined)?.teamName).teamCode}`;
  } catch {
    return "team:-";
  }
};

/** The organizer passphrase is guessed per address, so a guesser cannot lock the real organizer out from elsewhere. */
export const organizerKey: GuardKey = (req) => `organizer:${req.ip ?? "-"}`;

/**
 * Refuses with 429 once `key` has had too many wrong-PIN answers (a 401) in the window. Only a 401
 * counts: a malformed request or a taken name is not a guess. A right answer is never blocked by
 * its own earlier success, only by earlier failures.
 */
export function loginGuard(
  key: GuardKey,
  now: () => number = Date.now,
  limiter = new RateLimiter(LOGIN_FAILURES_MAX, LOGIN_FAILURES_WINDOW_MS),
): { check: RequestHandler; noteFailure: (req: Request, error: unknown) => void } {
  const check: RequestHandler = (req, res, next) => {
    if (!limiter.isFull(key(req), now())) return next();
    res.setHeader("Retry-After", String(Math.ceil(LOGIN_FAILURES_WINDOW_MS / 1000)));
    res.status(429).json({ error: TOO_MANY_LOGINS });
  };
  /** Call with the error a handler failed with. */
  const noteFailure = (req: Request, error: unknown): void => {
    if (error instanceof AuthError && error.status === 401) limiter.record(key(req), now());
  };
  return { check, noteFailure };
}
