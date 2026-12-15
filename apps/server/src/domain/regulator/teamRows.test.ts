import { describe, expect, it } from "vitest";
import type { Entity } from "../entities/entity.js";
import { teamRows } from "./teamRows.js";

const ledger = (id: string, cash: number, debt = 0, holdings: Record<string, number> = {}): Entity => ({ id, cash, debt, holdings, averageCost: {} });
const priceOf = () => 10;

describe("teamRows", () => {
  it("lists only the participants it is given, never a bot", () => {
    const ledgers = new Map([ledger("a", 500), ledger("b", 700), ledger("c", 0), ledger("bot", 9_999)].map((e) => [e.id, e]));
    const rows = teamRows(
      [{ id: "a", name: "Ant" }, { id: "b", name: "Bee" }, { id: "c", name: "Cat" }],
      (id) => ledgers.get(id),
      priceOf,
      () => false,
    );
    expect(rows.map((row) => row.name)).toEqual(["Bee", "Ant", "Cat"]);
    expect(rows.find((row) => row.entityId === "bot")).toBeUndefined();
  });

  it("shows a team's own figures and whether it is in a margin call", () => {
    const [row] = teamRows([{ id: "b", name: "Bee" }], () => ledger("b", 700, 100, { s1: 5 }), priceOf, (id) => id === "b");
    expect(row).toMatchObject({ entityId: "b", netValue: 650, cash: 700, debt: 100, inCall: true });
    expect(row!.ratio).toBeCloseTo(7.5);
  });

  it("has no ratio when nothing is borrowed, ", () => {
    const [row] = teamRows([{ id: "a", name: "Ant" }], () => ledger("a", 500), priceOf, () => false);
    expect(row).toEqual({ entityId: "a", name: "Ant", netValue: 500, cash: 500, debt: 0, ratio: null, inCall: false });
  });

  it("orders by net value, highest first, ties by name", () => {
    const cash: Record<string, number> = { a: 100, b: 300, c: 100, d: 300 };
    const rows = teamRows(
      [{ id: "a", name: "Zed" }, { id: "b", name: "Yan" }, { id: "c", name: "Amy" }, { id: "d", name: "Bob" }],
      (id) => ledger(id, cash[id]!),
      priceOf,
      () => false,
    );
    expect(rows.map((row) => row.name)).toEqual(["Bob", "Yan", "Amy", "Zed"]);
  });

  it("skips a participant whose ledger is not loaded", () => {
    expect(teamRows([{ id: "a", name: "Ant" }], () => undefined, priceOf, () => false)).toEqual([]);
  });
});
