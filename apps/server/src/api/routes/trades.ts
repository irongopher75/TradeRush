import { Router } from "express";
import type { TokenClaims } from "@trade-rush/shared";
import type { Trade } from "../../domain/engine/types.js";
import { requireToken } from "../bearer.js";

/** One company's trade history, oldest first: what the chart needs beyond the socket's recent trades. */
export function tradeRoutes(deps: {
  verifyToken: (token: string) => TokenClaims;
  listTrades: (stockId: string) => Promise<Trade[]>;
}): Router {
  const router = Router();
  router.get("/:stockId", requireToken(deps.verifyToken), (req, res, next) => {
    deps.listTrades(req.params.stockId!).then((trades) => res.json(trades), next);
  });
  return router;
}
