import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Server as SocketIOServer } from "socket.io";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { prisma } from "../../db/client.js";
import * as entityRepo from "../../db/repositories/entityRepo.js";
import { EntityService } from "../../services/entityService.js";
import { OrderService } from "../../services/orderService.js";
import { createSocketServer } from "../../ws/index.js";

// This suite does several serial round trips against a real, remote
// Supabase instance (stock/entity/position creates, two socket connects,
// two order submissions, a disconnect/reconnect). Vitest's 5s/10s defaults
// are too tight for that over a network connection — raise them for this
// file rather than loosening the fast domain-test defaults everywhere.
const NETWORK_TIMEOUT_MS = 30000;

describe("realtime order flow", () => {
  let httpServer: HttpServer | undefined;
  let io: SocketIOServer | undefined;
  let port: number;
  let stockId: string | undefined;
  let aliceId: string | undefined;
  let bobId: string | undefined;

  beforeAll(async () => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const stock = await prisma.stock.create({
      data: { symbol: `TEST-${suffix}`, name: "Phase 3 realtime test stock" },
    });
    stockId = stock.id;

    const entities = new EntityService();
    const orders = new OrderService(entities);

    const alice = await entityRepo.create(`alice-${suffix}`, "Alice", 1000);
    entities.hydrate(alice);
    aliceId = alice.id;

    const bob = await entityRepo.create(`bob-${suffix}`, "Bob", 1000);
    bobId = bob.id;
    await prisma.position.create({ data: { entityId: bobId, stockId, quantity: 10 } });
    entities.hydrate({ ...bob, holdings: { [stockId]: 10 } });

    httpServer = createServer();
    io = createSocketServer(httpServer, { entities, orders, corsOrigin: "*" });
    await new Promise<void>((resolve) => httpServer!.listen(0, resolve));
    port = (httpServer!.address() as { port: number }).port;
  }, NETWORK_TIMEOUT_MS);

  afterAll(async () => {
    // Guard every step so a beforeAll failure (which may leave some of
    // these unset, or earlier cleanup steps throwing) can't skip the rest
    // and orphan rows in the live Supabase project.
    io?.close();
    httpServer?.close();

    if (stockId) {
      try {
        await prisma.trade.deleteMany({ where: { stockId } });
        await prisma.order.deleteMany({ where: { stockId } });
        await prisma.position.deleteMany({ where: { stockId } });
      } catch (error) {
        console.warn("realtime.test cleanup: failed to delete trade/order/position rows", error);
      }
    }

    const entityIds = [aliceId, bobId].filter((id): id is string => Boolean(id));
    if (entityIds.length > 0) {
      try {
        await prisma.entity.deleteMany({ where: { id: { in: entityIds } } });
      } catch (error) {
        console.warn("realtime.test cleanup: failed to delete entity rows", error);
      }
    }

    if (stockId) {
      try {
        await prisma.stock.delete({ where: { id: stockId } });
      } catch (error) {
        console.warn("realtime.test cleanup: failed to delete stock row", error);
      }
    }

    await prisma.$disconnect();
  }, NETWORK_TIMEOUT_MS);

  function connect(entityId: string): Promise<ClientSocket> {
    return new Promise((resolve, reject) => {
      const socket = ioClient(`http://localhost:${port}`, {
        auth: { entityId, role: "participant" },
        forceNew: true,
      });
      socket.once("connect", () => resolve(socket));
      socket.once("connect_error", reject);
    });
  }

  it(
    "keeps two clients consistent through an order, a fill, and a reconnect",
    async () => {
      // beforeAll always assigns these before this test runs; if it threw
      // instead, vitest skips straight to afterAll and this body never runs.
      const stock = stockId!;
      const alice = aliceId!;
      const bob = bobId!;

      const aliceSocket = await connect(alice);
      const bobSocket = await connect(bob);

      // Subscribing itself triggers an immediate book:update snapshot back
      // to the subscriber. Consume that one first so the next listener
      // below catches the update caused by bob's sell, not this empty one.
      const aliceSubscribed = new Promise((resolve) => aliceSocket.once("book:update", resolve));
      const bobSubscribed = new Promise((resolve) => bobSocket.once("book:update", resolve));
      aliceSocket.emit("stock:subscribe", stock);
      bobSocket.emit("stock:subscribe", stock);
      await Promise.all([aliceSubscribed, bobSubscribed]);

      const aliceSeesBobsSell = new Promise<{ asks: unknown[] }>((resolve) =>
        aliceSocket.once("book:update", resolve),
      );
      const bobSellAck = await new Promise<{ ok: boolean }>((resolve) => {
        bobSocket.emit(
          "order:submit",
          { stockId: stock, side: "sell", type: "limit", price: 100, quantity: 5 },
          resolve,
        );
      });
      expect(bobSellAck.ok).toBe(true);
      expect((await aliceSeesBobsSell).asks).toHaveLength(1);

      const aliceSeesTrade = new Promise<{ quantity: number; price: number }>((resolve) =>
        aliceSocket.once("trade:executed", resolve),
      );
      const bobSeesPortfolioUpdate = new Promise<{ cash: number }>((resolve) =>
        bobSocket.once("portfolio:update", resolve),
      );
      const aliceBuyAck = await new Promise<{ ok: boolean }>((resolve) => {
        aliceSocket.emit(
          "order:submit",
          { stockId: stock, side: "buy", type: "limit", price: 100, quantity: 5 },
          resolve,
        );
      });
      expect(aliceBuyAck.ok).toBe(true);

      const trade = await aliceSeesTrade;
      expect(trade.quantity).toBe(5);
      expect(trade.price).toBe(100);

      const bobPortfolio = await bobSeesPortfolioUpdate;
      expect(bobPortfolio.cash).toBe(1000 + 5 * 100);

      aliceSocket.disconnect();

      const aliceReconnected = ioClient(`http://localhost:${port}`, {
        auth: { entityId: alice, role: "participant" },
        forceNew: true,
      });
      const resyncSnapshot = new Promise<{ cash: number; holdings: Record<string, number> }>((resolve) =>
        aliceReconnected.once("portfolio:update", resolve),
      );
      await new Promise<void>((resolve) => aliceReconnected.once("connect", resolve));

      const snapshot = await resyncSnapshot;
      expect(snapshot.cash).toBe(1000 - 5 * 100);
      expect(snapshot.holdings[stock]).toBe(5);

      aliceReconnected.disconnect();
      bobSocket.disconnect();
    },
    NETWORK_TIMEOUT_MS,
  );
});
