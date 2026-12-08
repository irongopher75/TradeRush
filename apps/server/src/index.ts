import { createServer } from "node:http";
import express from "express";
import { env } from "./config/env.js";
import * as entityRepo from "./db/repositories/entityRepo.js";
import * as marketRepo from "./db/repositories/marketRepo.js";
import * as stockRepo from "./db/repositories/stockRepo.js";
import { EntityService } from "./services/entityService.js";
import { MarketService } from "./services/marketService.js";
import { OrderService } from "./services/orderService.js";
import { createSocketServer } from "./ws/index.js";

async function bootstrap(): Promise<void> {
  const entities = new EntityService();
  const market = new MarketService(marketRepo.readTradingOpen);
  const orders = new OrderService(entities, () => market.isOpen);

  for (const entity of await entityRepo.loadAll()) {
    entities.hydrate(entity);
  }
  for (const stockId of await stockRepo.findAllIds()) {
    await orders.rehydrate(stockId);
  }
  await market.refresh();
  market.watch(() => console.log("market open"));

  const app = express();
  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  const httpServer = createServer(app);
  createSocketServer(httpServer, { entities, orders, corsOrigin: env.corsOrigin });

  httpServer.listen(env.port, () => {
    console.log(`server listening on :${env.port}`);
  });
}

bootstrap().catch((error) => {
  console.error("Failed to start server:", error);
  process.exit(1);
});
