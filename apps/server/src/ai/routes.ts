import { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { AI_MODES, type AiMode, type TokenClaims } from "@trade-rush/shared";
import { RateLimiter } from "../domain/engine/rateLimiter.js";
import { AiRejected, type AiService } from "./aiService.js";

export type AiApi = Pick<AiService, "status" | "start" | "ask" | "setMode" | "usage" | "currentMode">;

const LOGIN_AGAIN = "Please log in again.";
/** Requests of any kind one team may make a minute: the panel polls every 15 s and a question is paced separately. */
export const AI_REQUESTS_PER_MINUTE = 30;
const SLOW_DOWN = "Too many requests. Wait a moment.";

/** Routes under /api/ai. Teams use start, ask and status; organizers use admin/*. */
export function aiRoutes(
  ai: AiApi,
  verifyToken: (token: string) => TokenClaims,
  now: () => number = Date.now,
  limiter = new RateLimiter(AI_REQUESTS_PER_MINUTE, 60_000),
): Router {
  const router = Router();

  const claimsOf = (req: Request): TokenClaims => {
    const [scheme, token] = req.headers.authorization?.split(" ") ?? [];
    try {
      if (scheme !== "Bearer" || !token) throw new Error("No bearer token");
      return verifyToken(token);
    } catch {
      throw new AiRejected(401, LOGIN_AGAIN);
    }
  };

  /** Express 4 does not catch a rejected handler. A refusal's message is safe to show; anything else is not. */
  const route = (run: (req: Request) => Promise<unknown>): RequestHandler => (req: Request, res: Response, next: NextFunction) => {
    run(req).then(
      (body) => res.json(body),
      (error: unknown) => {
        if (error instanceof AiRejected) res.status(error.status).json({ error: error.message });
        else next(error);
      },
    );
  };

  const team = (req: Request): { entityId: string; teamName: string } => {
    const claims = claimsOf(req);
    if (claims.role !== "participant" || !claims.entityId) throw new AiRejected(403, "Only teams can use the advisor.");
    if (!limiter.tryTake(claims.entityId, now())) throw new AiRejected(429, SLOW_DOWN);
    return { entityId: claims.entityId, teamName: claims.teamName };
  };
  const organizer = (req: Request): void => {
    if (claimsOf(req).role !== "admin") throw new AiRejected(403, "Organizers only.");
  };

  router.get("/status", route(async (req) => ai.status(team(req).entityId)));
  router.post("/start", route(async (req) => ai.start(team(req).entityId)));
  router.post("/ask", route(async (req) => {
    const { entityId, teamName } = team(req);
    return ai.ask(entityId, teamName, (req.body as { prompt?: unknown } | undefined)?.prompt);
  }));
  router.get("/admin/usage", route(async (req) => {
    organizer(req);
    return ai.usage();
  }));
  router.post("/admin/mode", route(async (req) => {
    organizer(req);
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (!AI_MODES.includes(mode as AiMode)) throw new AiRejected(400, `Use one of: ${AI_MODES.join(", ")}.`);
    await ai.setMode(mode as AiMode);
    return ai.usage();
  }));
  return router;
}
