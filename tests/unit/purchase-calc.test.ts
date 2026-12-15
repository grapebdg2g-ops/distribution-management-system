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
    expect([a, b, c].map((x) => x.toFixed(2))).toEqual(["33.33", "33.33", "33.34"]);
  });
});
