import { describe, expect, it } from "vitest";
import { formatMoney, formatTime, formatShares, formatSignedMoney, formatSignedPercent } from "./format";

describe("formatMoney", () => {
  it("groups the Indian way with two decimals", () => {
    expect(formatMoney(100000)).toBe("₹1,00,000.00");
    expect(formatMoney(12345678.9)).toBe("₹1,23,45,678.90");
  });

  it("never shows a minus on nothing", () => {
    expect(formatMoney(-4e-16)).toBe("₹0.00");
  });
});

describe("formatSignedMoney", () => {
  it("always carries the direction of a change", () => {
    expect(formatSignedMoney(-200)).toBe("-₹200.00");
    expect(formatSignedMoney(1500)).toBe("+₹1,500.00");
  });

  it("gives no sign to a change that rounds to nothing", () => {
    expect(formatSignedMoney(0)).toBe("₹0.00");
    expect(formatSignedMoney(-0.001)).toBe("₹0.00");
  });
});

describe("formatSignedPercent", () => {
  it("turns a fraction into a signed percentage with two decimals", () => {
    expect(formatSignedPercent(0.1)).toBe("+10.00%");
    expect(formatSignedPercent(-0.02345)).toBe("-2.35%");
    expect(formatSignedPercent(0)).toBe("0.00%");
  });
});

describe("formatShares", () => {
  it("groups a share count the Indian way", () => {
    expect(formatShares(20)).toBe("20");
    expect(formatShares(1000000)).toBe("10,00,000");
  });
});

describe("formatTime", () => {
  it("reads a 24-hour clock with a leading zero", () => {
    expect(formatTime(new Date(2026, 0, 5, 9, 5).getTime())).toBe("09:05");
    expect(formatTime(new Date(2026, 0, 5, 21, 30).getTime())).toBe("21:30");
    expect(formatTime(new Date(2026, 0, 5, 0, 0).getTime())).toBe("00:00");
  });
});
