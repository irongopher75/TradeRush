import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { prisma } from "../../db/client.js";
import * as entityRepo from "../../db/repositories/entityRepo.js";
import { NETWORK_TIMEOUT_MS } from "../fixtures.js";

describe("fixed entities created once", { timeout: NETWORK_TIMEOUT_MS }, () => {
  const ids: string[] = [];
  const stocks: string[] = [];

  afterEach(async () => {
    const entityId = { in: ids.splice(0) };
    await prisma.position.deleteMany({ where: { entityId } });
    await prisma.entity.deleteMany({ where: { id: entityId } });
    await prisma.stock.deleteMany({ where: { id: { in: stocks.splice(0) } } });
    // Nothing of this test's stays behind.
    expect(await prisma.entity.count({ where: { id: entityId } })).toBe(0);
  }, NETWORK_TIMEOUT_MS);

  afterAll(() => prisma.$disconnect());

  async function stock(): Promise<string> {
    const suffix = randomUUID();
    const row = await prisma.stock.create({
      data: { symbol: `TEST-${suffix}`, name: "Test stock", sector: "Test", risk: "low", profile: "Test", openingPrice: 100 },
    });
    stocks.push(row.id);
    return row.id;
  }

  it("creates entities and positions, and a second call returns false and changes nothing", async () => {
    const [a, b] = [await stock(), await stock()];
    const one = `TEST-${randomUUID()}`;
    const two = `TEST-${randomUUID()}`;
    ids.push(one, two);
    const fixed = [one, two].map((id, index) => ({
      id,
      name: `Test fixed ${index}`,
      cash: 24_000.5,
      positions: [
        { stockId: a, quantity: 6, averageCost: 100 },
        { stockId: b, quantity: 6, averageCost: 250.1234 },
      ],
    }));

    expect(await entityRepo.createFixed(fixed)).toBe(true);
    const saved = (await entityRepo.loadAll()).filter((entity) => entity.id === one || entity.id === two);
    expect(saved.sort((x, y) => x.id.localeCompare(y.id))).toEqual(
      [one, two].sort().map((id) => ({
        id,
        cash: 24_000.5,
        debt: 0,
        holdings: { [a]: 6, [b]: 6 },
        averageCost: { [a]: 100, [b]: 250.1234 },
      })),
    );

    // Different values the second time: none of them may land.
    const again = fixed.map((entity) => ({
      ...entity,
      cash: 1,
      positions: entity.positions.map((position) => ({ ...position, quantity: 99 })),
    }));
    expect(await entityRepo.createFixed(again)).toBe(false);
    const rows = await prisma.entity.findMany({ where: { id: { in: [one, two] } }, include: { positions: true } });
    expect(rows.map((row) => row.cash.toNumber())).toEqual([24_000.5, 24_000.5]);
    expect(rows.flatMap((row) => row.positions.map((position) => position.quantity))).toEqual([6, 6, 6, 6]);
  });

  it("writes nothing when one position cannot be saved", async () => {
    const id = `TEST-${randomUUID()}`;
    ids.push(id);
    await expect(
      entityRepo.createFixed([{ id, name: "Test fixed", cash: 10, positions: [{ stockId: `TEST-${randomUUID()}`, quantity: 1, averageCost: 1 }] }]),
    ).rejects.toThrow();
    expect(await prisma.entity.count({ where: { id } })).toBe(0);
  });
});
