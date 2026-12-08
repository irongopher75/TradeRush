import { Router } from "express";
import type { Company, TokenClaims } from "@trade-rush/shared";

export function companyRoutes(deps: {
  verifyToken: (token: string) => TokenClaims;
  listCompanies: () => Promise<Company[]>;
}): Router {
  const router = Router();
  router.get("/", (req, res, next) => {
    const [scheme, token] = req.headers.authorization?.split(" ") ?? [];
    try {
      if (scheme !== "Bearer" || !token) throw new Error("No bearer token");
      deps.verifyToken(token);
    } catch {
      res.status(401).json({ error: "Please log in again." });
      return;
    }
    deps.listCompanies().then((companies) => res.json(companies), next);
  });
  return router;
}
