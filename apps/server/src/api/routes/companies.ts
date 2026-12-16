import { Router } from "express";
import type { Company, TokenClaims } from "@trade-rush/shared";
import { requireToken } from "../bearer.js";

export function companyRoutes(deps: {
  verifyToken: (token: string) => TokenClaims;
  listCompanies: () => Promise<Company[]>;
}): Router {
  const router = Router();
  router.get("/", requireToken(deps.verifyToken), (_req, res, next) => {
    deps.listCompanies().then((companies) => res.json(companies), next);
  });
  return router;
}
