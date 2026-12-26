import { describe, expect, it } from "vitest";
import type { Entity } from "../entities/entity.js";
import { standings, type GroupInfo } from "./standings.js";

const ledger = (id: string, cash: number, debt = 0, holdings: Record<string, number> = {}): Entity => ({ id, cash, debt, holdings, averageCost: {} });
const priceOf = () => 10;
const inCall = () => false;
const group = (members: GroupInfo["members"]): GroupInfo => ({ ledger: "g1", name: "Group of Bee", captain: "b", members });

describe("standings", () => {
  it("does not lift a weak team over the best trader for joining a group", () => {
    // Five teams near the start pool ₹500,700; the best trader works alone.
    const own = ["b", "c", "d", "e", "f"];
    const ledgers = new Map([ledger("a", 100_280), ledger("g1", 500_700)].map((entity) => [entity.id, entity]));
    const rows = standings(
      ["a", ...own].map((id) => ({ id, name: id.toUpperCase() })),
      (id) => ledgers.get(id),
      priceOf,
      [group(own.map((entityId) => ({ entityId, share: 0.2 })))],
      inCall,
    );
    expect(rows[0]).toMatchObject({ rank: 1, name: "A", netValue: 100_280, groupValue: null });
    expect(rows.slice(1).map((row) => row.netValue)).toEqual([100_140, 100_140, 100_140, 100_140, 100_140]);
  });

  it("lists only the participants it is given, never a bot or an emptied ledger", () => {
    const ledgers = new Map([ledger("a", 500), ledger("b", 0), ledger("bot", 9_999), ledger("g1", 700), ledger("c", 0)].map((e) => [e.id, e]));
    const rows = standings(
      [{ id: "a", name: "Ant" }, { id: "b", name: "Bee" }, { id: "c", name: "Cat" }],
      (id) => ledgers.get(id),
      priceOf,
      [group([{ entityId: "b", share: 0.75 }, { entityId: "c", share: 0.25 }])],
      inCall,
    );
    expect(rows.map((row) => [row.name, row.netValue])).toEqual([["Bee", 525], ["Ant", 500], ["Cat", 175]]);
    expect(rows.some((row) => row.entityId === "bot" || row.entityId === "g1")).toBe(false);
  });

  it("shows a group member its own part of the group's money, with the group's name and total", () => {
    const ledgers = new Map([ledger("b", 0), ledger("c", 0), ledger("g1", 700, 100, { s1: 5 })].map((e) => [e.id, e]));
    const rows = standings(
      [{ id: "b", name: "Bee" }, { id: "c", name: "Cat" }],
      (id) => ledgers.get(id),
      priceOf,
      [group([{ entityId: "b", share: 0.6 }, { entityId: "c", share: 0.4 }])],
      (id) => id === "g1",
    );
    const bee = rows.find((row) => row.name === "Bee")!;
    const cat = rows.find((row) => row.name === "Cat")!;
    expect(bee).toMatchObject({ entityId: "b", netValue: 390, cash: 420, debt: 60, group: "Group of Bee", groupValue: 650, captain: true, inCall: true });
    expect(cat).toMatchObject({ netValue: 260, cash: 280, debt: 40, group: "Group of Bee", groupValue: 650, captain: false });
    // The group is called as one, so its members share its ratio.
    expect(bee.ratio).toBeCloseTo(7.5);
    expect(cat.ratio).toBeCloseTo(7.5);
  });

  it("has no ratio when nothing is borrowed, and a team alone has no group", () => {
    const [row] = standings([{ id: "a", name: "Ant" }], () => ledger("a", 500), priceOf, [], inCall);
    expect(row).toEqual({
      rank: 1,
      entityId: "a",
      name: "Ant",
      netValue: 500,
      cash: 500,
      debt: 0,
      ratio: null,
      inCall: false,
      group: null,
      groupValue: null,
      captain: false,
      suspended: false,
    });
  });

  it("orders by net value, highest first; equal values share a rank and go by name", () => {
    const cash: Record<string, number> = { a: 100, b: 300, c: 100, d: 300 };
    const rows = standings(
      [{ id: "a", name: "Zed" }, { id: "b", name: "Yan" }, { id: "c", name: "Amy" }, { id: "d", name: "Bob" }],
      (id) => ledger(id, cash[id]!),
      priceOf,
      [],
      inCall,
    );
    expect(rows.map((row) => [row.rank, row.name])).toEqual([[1, "Bob"], [1, "Yan"], [3, "Amy"], [3, "Zed"]]);
  });

  it("skips a participant whose ledger is not loaded", () => {
    expect(standings([{ id: "a", name: "Ant" }], () => undefined, priceOf, [], inCall)).toEqual([]);
  });
});
