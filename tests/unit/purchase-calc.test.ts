import { describe, expect, it } from "vitest";
import { allocate, calcPurchase, proportional } from "@/lib/purchase-calc";
import { D } from "@/lib/money";

describe("landed cost allocation", () => {
  it("allocates in proportion and the shares add up exactly", () => {
    const s = allocate(new D("100"), [new D("1"), new D("1"), new D("1")]);
    expect(s.map((x) => x.toFixed(2))).toEqual(["33.33", "33.33", "33.34"]);
  });

  it("splits discount by value and costs by value (default)", () => {
    // Line A 10 × 100 = 1000, line B 5 × 200 − 0 = 1000; invoice discount 100; transport 300 (supplier) + labour 100 (paid in cash)
    const r = calcPurchase(
      [{ qty: "10", rate: "100" }, { qty: "5", rate: "200" }],
      "100",
      [{ amount: "300" }, { amount: "100", paidFromAccountId: "cash" }],
    );
    expect(r.errors).toEqual([]);
    expect(r.subtotal.toFixed(2)).toBe("2000.00");
    expect(r.grandTotal.toFixed(2)).toBe("2200.00"); // 2000 − 100 + 300 billed by the supplier
    expect(r.directCosts.toFixed(2)).toBe("100.00");
    expect(r.inventoryValue.toFixed(2)).toBe("2300.00"); // payable + cash paid
    expect(r.lines.map((l) => l.netValue.toFixed(2))).toEqual(["950.00", "950.00"]);
    expect(r.lines.map((l) => l.landedValue.toFixed(2))).toEqual(["1150.00", "1150.00"]);
    expect(r.lines.map((l) => l.landedUnitCost.toFixed(4))).toEqual(["115.0000", "230.0000"]);
  });

  it("can split costs by quantity", () => {
    const r = calcPurchase([{ qty: "10", rate: "100" }, { qty: "30", rate: "10" }], "0", [{ amount: "40" }], "BY_QUANTITY");
    expect(r.lines.map((l) => l.costShare.toFixed(2))).toEqual(["10.00", "30.00"]);
  });

  it("handles free goods (zero value) without dividing by zero", () => {
    const r = calcPurchase([{ qty: "2", rate: "0" }, { qty: "2", rate: "0" }], "0", [{ amount: "10" }]);
    expect(r.lines.map((l) => l.landedValue.toFixed(2))).toEqual(["5.00", "5.00"]);
  });

  it("reports impossible discounts", () => {
    expect(calcPurchase([{ qty: "1", rate: "10", discount: "11" }], "0", []).errors).toHaveLength(1);
    expect(calcPurchase([{ qty: "1", rate: "10" }], "10.01", []).errors).toContain("The invoice discount is larger than the subtotal");
  });

  it("values partial returns proportionally and the last units take the remainder", () => {
    // 3 units worth 100.00: return 1, then 1, then the last 1
    const a = proportional("100", "3", "0", "0", "1");
    const b = proportional("100", "3", "1", a, "1");
    const c = proportional("100", "3", "2", a.plus(b), "1");
    expect([a, b, c].map((x) => x.toFixed(2))).toEqual(["33.33", "33.34", "33.33"]); // rounded on the running total: 33.33, 66.67, 100.00
  });
});

describe("rounding edge cases", () => {
  const f = (xs: InstanceType<typeof D>[]) => xs.map((x) => x.toFixed(2));

  it("never gives a negative share to a zero-weight line (free goods last)", () => {
    // Half-up rounding per line would give 0.01 + 0.01 and leave −0.01 for the free line.
    expect(f(allocate(new D("0.01"), [new D("1"), new D("1"), new D("0")]))).toEqual(["0.00", "0.01", "0.00"]);
    const r = calcPurchase([{ qty: "1", rate: "1" }, { qty: "1", rate: "1" }, { qty: "5", rate: "0" }], "0", [{ amount: "0.01" }]);
    expect(r.errors).toEqual([]);
    expect(r.lines.every((l) => l.landedValue.gte(0))).toBe(true);
    expect(r.inventoryValue.toFixed(2)).toBe("2.01");
  });

  it("shares always add up exactly and are never negative", () => {
    for (let n = 1; n <= 7; n++) for (const amt of ["0.01", "0.02", "0.05", "1.00", "99.99", "1234.57"]) {
      const weights = Array.from({ length: n }, (_, i) => new D(i % 3 === 2 ? 0 : (i * 37) % 11 + 1));
      const s = allocate(new D(amt), weights);
      expect(s.reduce((a, x) => a.plus(x), new D(0)).toFixed(2)).toBe(amt);
      expect(s.every((x) => x.gte(0) && x.decimalPlaces() <= 2)).toBe(true);
    }
  });

  it("successive partial returns never exceed the line value or go negative", () => {
    // 0.02 over 4 units: rounding each single unit half-up (0.005 → 0.01) would hand out 0.03.
    let qty = new D(0), value = new D(0);
    const parts: string[] = [];
    for (let i = 0; i < 4; i++) {
      const v = proportional("0.02", "4", qty, value, "1");
      parts.push(v.toFixed(2));
      qty = qty.plus(1); value = value.plus(v);
    }
    expect(parts.every((p) => Number(p) >= 0)).toBe(true);
    expect(value.toFixed(2)).toBe("0.02");
    // Uneven parts of a larger line still add up to the paisa.
    let q2 = new D(0), v2 = new D(0);
    for (const part of ["3", "1", "2", "1"]) { const v = proportional("100.00", "7", q2, v2, part); q2 = q2.plus(part); v2 = v2.plus(v); }
    expect(v2.toFixed(2)).toBe("100.00");
  });
});
