import { describe, expect, it } from "vitest";
import { dec, money, cost, qty, moneyStr, sum, formatBDT, formatNumber } from "@/lib/money";

describe("money helpers", () => {
  it("avoids floating point errors", () => {
    expect(dec("0.1").plus("0.2").toString()).toBe("0.3");
    expect(sum(["0.1", "0.2", "0.3"]).toFixed(2)).toBe("0.60");
  });

  it("rounds half-up to paisa", () => {
    expect(moneyStr("2.345")).toBe("2.35");
    expect(moneyStr("2.344")).toBe("2.34");
    expect(moneyStr("-2.345")).toBe("-2.35");
    expect(money("1.005").toFixed(2)).toBe("1.01"); // 1.005 is 1.00499.. in binary float
  });

  it("keeps 4dp for cost and 3dp for quantity", () => {
    expect(cost("10.123456").toFixed(4)).toBe("10.1235");
    expect(qty("1.23456").toFixed(3)).toBe("1.235");
  });

  it("computes weighted average cost exactly", () => {
    // 10 @ 12.50 + 7 @ 13.10 → 219.20 / 17
    const avg = cost(dec(10).times("12.50").plus(dec(7).times("13.10")).div(17));
    expect(avg.toFixed(4)).toBe("12.7471");
  });

  it("parses comma-grouped strings and rejects garbage", () => {
    expect(dec("1,23,456.78").toString()).toBe("123456.78");
    expect(() => dec("12abc")).toThrow();
    expect(() => dec("NaN")).toThrow();
    expect(dec("").toString()).toBe("0");
  });

  it("formats BDT in standard and lakh styles", () => {
    expect(formatBDT("1234567.5")).toBe("৳ 1,234,567.50");
    expect(formatBDT("1234567.5", { style: "south_asian" })).toBe("৳ 12,34,567.50");
    expect(formatBDT("-50")).toBe("-৳ 50.00");
    expect(formatBDT("0")).toBe("৳ 0.00");
    expect(formatNumber("999", 0)).toBe("999");
    expect(formatNumber("100000", 2, "south_asian")).toBe("1,00,000.00");
  });
});
