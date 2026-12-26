import { describe, expect, it } from "vitest";
import {
  formatCountdown,
  formatMoney,
  formatPercent,
  formatRatio,
  formatRupees,
  formatShares,
  formatSignedMoney,
  formatSignedPercent,
  formatTime,
} from "./format";

describe("formatRupees", () => {
  it("leaves out the paise of a whole amount", () => {
    expect(formatRupees(100_000)).toBe("₹1,00,000");
    expect(formatRupees(90.9)).toBe("₹90.90");
    expect(formatRupees(199.999)).toBe("₹200");
  });
});

describe("formatRatio", () => {
  it("reads to two decimals with a times sign", () => {
    expect(formatRatio(1.6234)).toBe("1.62×");
    expect(formatRatio(1.5)).toBe("1.50×");
    expect(formatRatio(12)).toBe("12.00×");
  });
});

describe("formatCountdown", () => {
  it("reads minutes and seconds, counting a part second as a whole one", () => {
    expect(formatCountdown(45_000)).toBe("0:45");
    expect(formatCountdown(245_000)).toBe("4:05");
    expect(formatCountdown(44_200)).toBe("0:45");
    expect(formatCountdown(3_600_000)).toBe("60:00");
  });

  it("never reads below nothing", () => {
    expect(formatCountdown(0)).toBe("0:00");
    expect(formatCountdown(-5000)).toBe("0:00");
  });
});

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

describe("formatPercent", () => {
  it("reads a fraction as an unsigned percentage to two decimals", () => {
    expect(formatPercent(0.625)).toBe("62.50%");
    expect(formatPercent(1)).toBe("100.00%");
    expect(formatPercent(0.3333)).toBe("33.33%");
  });
});
