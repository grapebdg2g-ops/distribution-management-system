/** Phase 5 Step 5 — target achievement maths (docs/PHASE5_STEP5_PLAN.md §4: T1, T2, T10, T15, U1, U2). */
import { describe, expect, it } from "vitest";
import {
  achievementByMonth, achievementLines, achievementPercent, achievementVariance, monthLabel, monthStartEnd, monthsBetween,
} from "@/lib/target-calc";

const facts = {
  invoices: [
    { id: "INV-1", date: "2026-01-10", goods: "20000.00", reversedOn: null },
    { id: "INV-4", date: "2026-01-20", goods: "5999.60", reversedOn: null },
    { id: "INV-5", date: "2026-02-26", goods: "12000.00", reversedOn: "2026-03-02" },
    { id: "INV-6", date: "2026-03-10", goods: "3000.00", reversedOn: "2026-03-15" },
  ],
  allocations: [
    { paymentId: "FC-1", saleId: "INV-1", amount: "20000.00", date: "2026-02-11", reversedOn: null },
    { paymentId: "AT-5", saleId: "INV-5", amount: "4000.00", date: "2026-02-26", reversedOn: "2026-03-02" },
    { paymentId: "C-7", saleId: "INV-4", amount: "5999.60", date: "2026-02-20", reversedOn: "2026-03-05" },
  ],
  returns: [{ id: "RET-1", saleId: "INV-1", total: "2000.00", date: "2026-03-03" }],
};
const byMonth = (from: string, to: string) => {
  const m = achievementByMonth(achievementLines(facts, from, to));
  return Object.fromEntries([...m].map(([k, v]) => [k, [v.sales.toFixed(2), v.collections.toFixed(2)]]));
};

describe("achievement per month (B8, T1, T2)", () => {
  it("sales: invoices − reversals − returns in their own months; collections: allocations − reversals; returns never touch collections", () => {
    expect(byMonth("2026-01-01", "2026-03-31")).toEqual({
      "2026-01": ["25999.60", "0.00"],
      "2026-02": ["12000.00", "29999.60"],
      "2026-03": ["-14000.00", "-9999.60"], // −12,000 (INV-5 reversed) + 3,000 − 3,000 (INV-6) − 2,000 (return); −4,000 − 5,999.60
    });
  });

  it("completed months stay unchanged when later months are added; a range only counts what is dated inside it (U1)", () => {
    expect(byMonth("2026-01-01", "2026-02-28")).toEqual({ "2026-01": ["25999.60", "0.00"], "2026-02": ["12000.00", "29999.60"] });
    expect(byMonth("2026-03-01", "2026-03-31")).toEqual({ "2026-03": ["-14000.00", "-9999.60"] });
  });

  it("Asia/Dhaka calendar month edges: the last and first day belong to their own months", () => {
    const f = { invoices: [{ id: "a", date: "2026-01-31", goods: "1.00", reversedOn: "2026-02-01" }], allocations: [], returns: [] };
    const m = achievementByMonth(achievementLines(f, "2026-01-01", "2026-02-28"));
    expect([m.get("2026-01")?.sales.toFixed(2), m.get("2026-02")?.sales.toFixed(2)]).toEqual(["1.00", "-1.00"]);
  });

  it("lines are dated and signed, in date order, invoices before their reversals on the same day", () => {
    const l = achievementLines(facts, "2026-03-01", "2026-03-31");
    expect(l.map((x) => [x.date, x.kind, x.amount])).toEqual([
      ["2026-03-02", "INVOICE_REVERSAL", "-12000.00"], ["2026-03-02", "COLLECTION_REVERSAL", "-4000.00"],
      ["2026-03-03", "RETURN", "-2000.00"], ["2026-03-05", "COLLECTION_REVERSAL", "-5999.60"],
      ["2026-03-10", "INVOICE", "3000.00"], ["2026-03-15", "INVOICE_REVERSAL", "-3000.00"],
    ]);
  });
});

describe("percent and variance (T10, T15, U2)", () => {
  it("half up to 2 decimals; zero or missing target → null (shown —); negative stays negative", () => {
    expect(achievementPercent("25999.60", "25000")).toBe("104.00");
    expect(achievementPercent("20000", "30000")).toBe("66.67");
    expect(achievementPercent("1", "3")).toBe("33.33");
    expect(achievementPercent("2", "3")).toBe("66.67");
    expect(achievementPercent("66.665", "100")).toBe("66.67"); // half up, not banker's
    expect(achievementPercent("-4000", "8000")).toBe("-50.00");
    expect(achievementPercent("-0.005", "1")).toBe("-0.50");
    expect(achievementPercent("5000", "0")).toBeNull();
    expect(achievementPercent("5000", null)).toBeNull();
    expect(achievementVariance("-4000", "8000")).toBe("-12000.00");
    expect(achievementVariance("5000", "0")).toBe("5000.00");
    expect(achievementVariance("5000", null)).toBeNull();
  });
});

describe("months", () => {
  it("ranges, bounds and labels", () => {
    expect(monthsBetween("2026-11", "2027-02")).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
    expect(monthsBetween("2025-01", "2026-12")).toHaveLength(24);
    expect(monthsBetween("2026-03", "2026-02")).toEqual([]);
    expect(monthStartEnd("2028-02")).toEqual({ start: "2028-02-01", end: "2028-02-29" });
    expect(monthStartEnd("2026-12")).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(monthLabel("2026-02")).toBe("Feb 2026");
  });
});
