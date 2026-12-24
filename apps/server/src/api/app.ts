import cors from "cors";
import express, { type ErrorRequestHandler, type Express } from "express";
import type { Company, TokenClaims } from "@trade-rush/shared";
import { AuthError, BAD_SHAPE } from "../services/authService.js";
import { authRoutes, type AuthApi } from "./routes/auth.js";
import { companyRoutes } from "./routes/companies.js";
import { tradeRoutes } from "./routes/trades.js";
import { aiRoutes, type AiApi } from "../ai/routes.js";
import type { Trade } from "../domain/engine/types.js";

/**
 * Errors can carry request bodies and query arguments, which hold PINs and PIN
 * hashes. Only the error's kind and code are ever logged.
 */
const handleError: ErrorRequestHandler = (error, req, res, _next) => {
  if (error instanceof AuthError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  // The body parser's own refusals: malformed or oversized input.
  if (error.status >= 400 && error.status < 500) {
    res.status(400).json({ error: BAD_SHAPE });
    return;
  }
  console.error(`${req.method} ${req.baseUrl}${req.path} failed:`, error.name, error.code ?? "");
  res.status(500).json({ error: "Something went wrong. Try again." });
};

export function createApp(deps: {
  auth: AuthApi;
  verifyToken: (token: string) => TokenClaims;
  listCompanies: () => Promise<Company[]>;
  listTrades: (stockId: string) => Promise<Trade[]>;
  corsOrigin: string;
  /** The AI advisor; without it there are no /api/ai routes. */
  ai?: AiApi;
}): Express {
  const app = express();
  // Behind Render's proxy, so `req.ip` is the caller's address and not the proxy's.
  app.set("trust proxy", 1);
  app.use(cors({ origin: deps.corsOrigin }));
  app.use(express.json({ limit: "2kb" }));
  app.get("/health", (_req, res) => {
       res.json({ status: "ok" });
  });
  app.use("/api/auth", authRoutes(deps.auth));
  app.use("/api/companies", companyRoutes(deps));
  app.use("/api/trades", tradeRoutes(deps));
  if (deps.ai) app.use("/api/ai", aiRoutes(deps.ai, deps.verifyToken));
  app.use(handleError);
  return app;
}
