import { Router, type Request, type RequestHandler } from "express";
import type { AuthService } from "../../services/authService.js";
import { loginGuard, organizerKey, teamKey } from "../loginGuard.js";

export type AuthApi = Pick<AuthService, "register" | "login" | "organizerLogin" | "nameStatus">;

/** Express 4 does not catch a rejected handler, so every route goes through here. */
function reply(
  status: number,
  handle: (req: Request) => Promise<unknown>,
  onError?: (req: Request, error: unknown) => void,
): RequestHandler {
  return (req, res, next) => {
    handle(req).then(
      (body) => res.status(status).json(body),
      (error) => {
        onError?.(req, error);
        next(error);
      },
    );
  };
}

export function authRoutes(auth: AuthApi): Router {
  const router = Router();
  const team = loginGuard(teamKey);
  const organizer = loginGuard(organizerKey);
  router.post("/register", reply(201, (req) => auth.register(req.body)));
  router.post("/login", team.check, reply(200, (req) => auth.login(req.body), team.noteFailure));
  router.post("/organizer", organizer.check, reply(200, (req) => auth.organizerLogin(req.body), organizer.noteFailure));
  // A repeated parameter arrives as an array; the service refuses anything but a string.
  router.get("/name-status", reply(200, (req) => auth.nameStatus(req.query.teamName as string)));
  return router;
}
