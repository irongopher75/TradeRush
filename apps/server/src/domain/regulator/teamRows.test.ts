import { describe, expect, it } from "vitest";
import type { Entity } from "../entities/entity.js";
import { teamRows, type GroupInfo } from "./teamRows.js";

const ledger = (id: string, cash: number, debt = 0, holdings: Record<string, number> = {}): Entity => ({ id, cash, debt, holdings, averageCost: {} });
const priceOf = () => 10;

describe("teamRows", () => {
  it("lists only the participants it is given, never a bot or an emptied ledger", () => {
    const ledgers = new Map([ledger("a", 500), ledger("b", 0), ledger("bot", 9_999), ledger("g1", 700)].map((e) => [e.id, e]));
    const groups: GroupInfo[] = [{ ledger: "g1", name: "Group of Bee", captain: "b", members: ["b", "c"] }];
    ledgers.set("c", ledger("c", 0));
    const rows = teamRows(
      [{ id: "a", name: "Ant" }, { id: "b", name: "Bee" }, { id: "c", name: "Cat" }],
      (id) => ledgers.get(id),
      priceOf,
      groups,
      () => false,
    );
    expect(rows.map((row) => row.name)).toEqual(["Bee", "Cat", "Ant"]);
    expect(rows.find((row) => row.entityId === "bot")).toBeUndefined();
    expect(rows.find((row) => row.entityId === "g1")).toBeUndefined();
  });

  it("shows a group member the group's figures, its group name and whether it leads", () => {
    const ledgers = new Map([ledger("b", 0), ledger("c", 0), ledger("g1", 700, 100, { s1: 5 })].map((e) => [e.id, e]));
    const rows = teamRows(
      [{ id: "b", name: "Bee" }, { id: "c", name: "Cat" }],
      (id) => ledgers.get(id),
      priceOf,
      [{ ledger: "g1", name: "Group of Bee", captain: "b", members: ["b", "c"] }],
      (id) => id === "g1",
    );
    const bee = rows.find((row) => row.name === "Bee")!;
    const cat = rows.find((row) => row.name === "Cat")!;
    expect(bee).toMatchObject({ entityId: "b", netValue: 650, cash: 700, debt: 100, group: "Group of Bee", captain: true, inCall: true });
    expect(cat).toMatchObject({ netValue: 650, group: "Group of Bee", captain: false });
    expect(bee.ratio).toBeCloseTo(7.5);
  });

  it("has no ratio when nothing is borrowed, and a team alone has no group", () => {
    const [row] = teamRows([{ id: "a", name: "Ant" }], () => ledger("a", 500), priceOf, [], () => false);
    expect(row).toEqual({ entityId: "a", name: "Ant", netValue: 500, cash: 500, debt: 0, ratio: null, inCall: false, group: null, captain: false, suspended: false });
  });

  it("orders by net value, highest first, ties by name", () => {
    const cash: Record<string, number> = { a: 100, b: 300, c: 100, d: 300 };
    const rows = teamRows(
      [{ id: "a", name: "Zed" }, { id: "b", name: "Yan" }, { id: "c", name: "Amy" }, { id: "d", name: "Bob" }],
      (id) => ledger(id, cash[id]!),
      priceOf,
      [],
      () => false,
    );
    expect(rows.map((row) => row.name)).toEqual(["Bob", "Yan", "Amy", "Zed"]);
  });

  it("skips a participant whose ledger is not loaded", () => {
    expect(teamRows([{ id: "a", name: "Ant" }], () => undefined, priceOf, [], () => false)).toEqual([]);
  });
});
