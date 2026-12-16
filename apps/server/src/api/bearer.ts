import type { RequestHandler } from "express";
import type { TokenClaims } from "@trade-rush/shared";

/** Lets a request through only with a valid bearer token; otherwise answers 401. */
export const requireToken =
  (verifyToken: (token: string) => TokenClaims): RequestHandler =>
  (req, res, next) => {
    const [scheme, token] = req.headers.authorization?.split(" ") ?? [];
    try {
      if (scheme !== "Bearer" || !token) throw new Error("No bearer token");
      verifyToken(token);
      next();
    } catch {
      res.status(401).json({ error: "Please log in again." });
    }
  };
