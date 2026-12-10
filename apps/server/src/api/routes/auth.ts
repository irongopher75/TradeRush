import { Router, type Request, type RequestHandler } from "express";
import type { AuthService } from "../../services/authService.js";

export type AuthApi = Pick<AuthService, "register" | "login" | "organizerLogin" | "nameStatus">;

/** Express 4 does not catch a rejected handler, so every route goes through here. */
function reply(status: number, handle: (req: Request) => Promise<unknown>): RequestHandler {
  return (req, res, next) => {
    handle(req).then((body) => res.status(status).json(body), next);
  };
}

export function authRoutes(auth: AuthApi): Router {
  const router = Router();
  router.post("/register", reply(201, (req) => auth.register(req.body)));
  router.post("/login", reply(200, (req) => auth.login(req.body)));
  router.post("/organizer", reply(200, (req) => auth.organizerLogin(req.body)));
  // A repeated parameter arrives as an array; the service refuses anything but a string.
  router.get("/name-status", reply(200, (req) => auth.nameStatus(req.query.teamName as string)));
  return router;
}
