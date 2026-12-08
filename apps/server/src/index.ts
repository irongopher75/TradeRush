import { createServer } from "node:http";
import { createApp } from "./api/app.js";
import { env } from "./config/env.js";
import * as entityRepo from "./db/repositories/entityRepo.js";
import { prisma } from "./db/client.js";
import * as marketRepo from "./db/repositories/marketRepo.js";
import * as settlementRepo from "./db/repositories/settlementRepo.js";
import * as stockRepo from "./db/repositories/stockRepo.js";
import { broadcastMarketStatus } from "./realtime/broadcast.js";
import { AuthService, verifyToken } from "./services/authService.js";
import { EntityService } from "./services/entityService.js";
import { MarketService } from "./services/marketService.js";
import { OrderService } from "./services/orderService.js";
import { WriteQueue } from "./services/writeQueue.js";
import { createSocketServer } from "./ws/index.js";

/** How long a normal stop waits for unsaved writes before giving up on them. */
const SHUTDOWN_DRAIN_MS = 20_000;

async function bootstrap(): Promise<void> {
  const entities = new EntityService();
  const market = new MarketService(marketRepo.readTradingOpen);
  const writes = new WriteQueue(settlementRepo.save);
  const orders = new OrderService(entities, () => market.isOpen, writes);

  for (const entity of await entityRepo.loadAll()) {
    entities.hydrate(entity);
  }
  for (const stockId of await stockRepo.findAllIds()) {
    await orders.rehydrate(stockId);
  }
  await market.refresh();

  const auth = new AuthService({
    entities,
    secret: env.jwtSecret,
    // Read from the database, so registration closes the moment the market is opened.
    isRegistrationOpen: async () => !(await marketRepo.readTradingOpen()),
    listCompanies: stockRepo.findAll,
  });
  const shared = {
    verifyToken: (token: string) => verifyToken(token, env.jwtSecret),
    corsOrigin: env.corsOrigin,
  };

  const httpServer = createServer(createApp({ ...shared, auth, listCompanies: stockRepo.findAll }));
  const io = createSocketServer(httpServer, { ...shared, orders, market });
  const stopWatching = market.watch(() => {
    broadcastMarketStatus(io, true);
    console.log("market open");
  });

  httpServer.listen(env.port, () => {
    console.log(`server listening on :${env.port}`);
  });

  // Orders are confirmed before they are saved, so a normal stop saves what is still waiting.
  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal}: taking no more orders, saving ${writes.size} writes.`);
    stopWatching();
    // Disconnects every client and closes the HTTP server, so no order can arrive after this.
    io.close();
    const lost = await writes.drain(SHUTDOWN_DRAIN_MS);
    if (lost > 0) console.error(`Exiting with ${lost} writes not saved.`);
    await prisma.$disconnect();
    process.exit(lost > 0 ? 1 : 0);
  };
  // Kept on, so a second Ctrl-C while saving is ignored rather than killing the process.
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
}

bootstrap().catch((error) => {
  console.error("Failed to start server:", error);
  process.exit(1);
});
