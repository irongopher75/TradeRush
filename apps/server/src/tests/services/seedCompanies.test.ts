import { describe, expect, it, vi } from "vitest";
import { STARTER_SHARES, STARTING_CASH, STARTING_VALUE } from "@trade-rush/shared";
import { COMPANIES } from "../../domain/market/stocks.js";
import { seedCompanies } from "../../services/marketService.js";

describe("seedCompanies", () => {
  it("inserts the six companies into an unseeded market", async () => {
    const insert = vi.fn(async () => {});
    await expect(seedCompanies({ anyExists: async () => false, insert })).resolves.toBe(true);
    expect(insert).toHaveBeenCalledWith(COMPANIES);
    expect(COMPANIES.map((c) => [c.symbol, c.openingPrice])).toEqual([
      ["NEXO", 200],
      ["APEX", 180],
      ["SOLS", 150],
      ["MEDI", 220],
      ["VOLT", 160],
      ["CRST", 90],
    ]);
  });

  it("writes nothing if any listed symbol already exists", async () => {
    const insert = vi.fn(async () => {});
    const anyExists = vi.fn(async () => true);
    await expect(seedCompanies({ anyExists, insert })).resolves.toBe(false);
    expect(anyExists).toHaveBeenCalledWith(["NEXO", "APEX", "SOLS", "MEDI", "VOLT", "CRST"]);
    expect(insert).not.toHaveBeenCalled();
  });

  it("starts every participant at the advertised value", () => {
    const shares = COMPANIES.reduce((sum, c) => sum + c.openingPrice * STARTER_SHARES, 0);
    expect(STARTING_CASH + shares).toBe(STARTING_VALUE);
  });
});
