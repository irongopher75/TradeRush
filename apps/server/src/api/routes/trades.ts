import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { Router } from "express";
import type { TokenClaims } from "@trade-rush/shared";
import type { Trade } from "../../domain/engine/types.js";
import { requireToken } from "../bearer.js";

const compress = promisify(gzip);

/** One company's trade history, oldest first: what the chart needs beyond the socket's recent trades. */
export function tradeRoutes(deps: {
  verifyToken: (token: string) => TokenClaims;
  listTrades: (stockId: string) => Promise<Trade[]>;
}): Router {
  const router = Router();
  router.get("/:stockId", requireToken(deps.verifyToken), (req, res, next) => {
    deps
      .listTrades(req.params.stockId!)
      .then(async (trades) => {
        res.vary("Accept-Encoding");
        if (!req.acceptsEncodings("gzip")) return res.json(trades);
        // Over a megabyte for a busy company late in the event, and about a fifth of that compressed.
        const body = await compress(JSON.stringify(trades));
        res.set("Content-Encoding", "gzip").type("json").send(body);
      })
      .catch(next);
  });
  return router;
}
