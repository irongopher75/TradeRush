import { createServer } from "node:http";
import express from "express";
import { env } from "./config/env.js";
import { prisma } from "./db/client.js";
import * as entityRepo from "./db/repositories/entityRepo.js";
import { EntityService } from "./services/entityService.js";
import { OrderService } from "./services/orderService.js";
import { createSocketServer } from "./ws/index.js";

async function bootstrap(): Promise<void> {
  const entities = new EntityService();
  const orders = new OrderService(entities);

  for (const entity of await entityRepo.loadAll()) {
    entities.hydrate(entity);
  }
  for (const stock of await prisma.stock.findMany()) {
    await orders.rehydrate(stock.id);
  }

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
