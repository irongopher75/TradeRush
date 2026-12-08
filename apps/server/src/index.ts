import { createServer } from "node:http";
import { createApp } from "./api/app.js";
import { env } from "./config/env.js";
import * as entityRepo from "./db/repositories/entityRepo.js";
import * as marketRepo from "./db/repositories/marketRepo.js";
import * as stockRepo from "./db/repositories/stockRepo.js";
import { broadcastMarketStatus } from "./realtime/broadcast.js";
import { AuthService, verifyToken } from "./services/authService.js";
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
  market.watch(() => {
    broadcastMarketStatus(io, true);
    console.log("market open");
  });

  httpServer.listen(env.port, () => {
    console.log(`server listening on :${env.port}`);
  });
}

bootstrap().catch((error) => {
  console.error("Failed to start server:", error);
  process.exit(1);
});
