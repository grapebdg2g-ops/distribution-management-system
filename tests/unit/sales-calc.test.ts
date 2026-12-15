import { describe, expect, it } from "vitest";
import { ageBucket as ageBucketPure, calcSale, isBelowCost, lossPerUnit } from "@/lib/sales-calc";

const s = (v: { toFixed: (n: number) => string }) => v.toFixed(2);

describe("sales invoice maths", () => {
  it("computes line totals, invoice-discount shares, round-off and grand total", () => {
    const c = calcSale([{ qty: "3", rate: "33.33", discount: "0.99" }, { qty: "1", rate: "10" }], { invoiceDiscount: "10", deliveryCharge: "50", roundOff: "-0.50", roundOffLimit: "1" });
    expect(c.errors).toEqual([]);
    expect(s(c.lines[0].lineTotal)).toBe("99.00");
    expect(s(c.subtotal)).toBe("109.00");
    // 10 split by 99 : 10 → 9.08 + 0.92 (largest remainder, sums exactly)
    expect(s(c.lines[0].share)).toBe("9.08");
    expect(s(c.lines[1].share)).toBe("0.92");
    expect(s(c.lines[0].net.plus(c.lines[1].net))).toBe("99.00");
    expect(s(c.grandTotal)).toBe("148.50");
  });

  it("rounds half-up and keeps the shares summing to the invoice discount", () => {
    const c = calcSale([{ qty: "1", rate: "0.01" }, { qty: "1", rate: "0.01" }, { qty: "1", rate: "0.01" }], { invoiceDiscount: "0.02" });
    expect(c.lines.reduce((a, l) => a.plus(l.share), c.lines[0].share.minus(c.lines[0].share)).toFixed(2)).toBe("0.02");
    const r = calcSale([{ qty: "0.333", rate: "10.005" }]);
    expect(s(r.lines[0].lineTotal)).toBe("3.33");
  });

  it("refuses round-off above the limit, discounts above the value or the configured %", () => {
    expect(calcSale([{ qty: "1", rate: "100" }], { roundOff: "1.01", roundOffLimit: "1.00" }).errors).toContain("Round-off must be within ±৳1.00");
    expect(calcSale([{ qty: "1", rate: "100" }], { roundOff: "-10.01" }).errors[0]).toMatch(/Round-off/);
    expect(calcSale([{ qty: "1", rate: "100" }], { roundOff: "10" }).errors).toEqual([]);
    expect(calcSale([{ qty: "1", rate: "100", discount: "101" }]).errors[0]).toMatch(/exceed the line value/);
    expect(calcSale([{ qty: "1", rate: "100" }], { invoiceDiscount: "101" }).errors[0]).toMatch(/exceed the subtotal/);
    expect(calcSale([{ qty: "1", rate: "100", discount: "11" }], { maxItemDiscountPercent: "10" }).errors[0]).toMatch(/10%/);
    expect(calcSale([{ qty: "1", rate: "100" }], { invoiceDiscount: "6", maxInvoiceDiscountPercent: "5" }).errors[0]).toMatch(/5%/);
  });

  it("applies VAT on the net value only when VAT is enabled", () => {
    const off = calcSale([{ qty: "2", rate: "100", vatRate: "15" }], { invoiceDiscount: "20" });
    expect(s(off.vatAmount)).toBe("0.00");
    const on = calcSale([{ qty: "2", rate: "100", vatRate: "15" }], { invoiceDiscount: "20", vatEnabled: true });
    expect(s(on.vatAmount)).toBe("27.00"); // (200 − 20) × 15%
    expect(s(on.grandTotal)).toBe("207.00");
  });

  it("net unit price includes item and invoice discounts (decision Q8)", () => {
    const c = calcSale([{ qty: "10", rate: "12", discount: "10" }], { invoiceDiscount: "15" });
    expect(c.lines[0].netUnit.toFixed(2)).toBe("9.50");
    expect(isBelowCost(c.lines[0].net, "10", "10.00")).toBe(true);
    expect(isBelowCost(c.lines[0].net, "10", "9.50")).toBe(false);
    expect(lossPerUnit(c.lines[0].net, "10", "10.00").toFixed(4)).toBe("0.5000");
    expect(lossPerUnit(c.lines[0].net, "10", "9.00").toFixed(4)).toBe("0.0000");
  });

  it("ageing buckets by invoice date", () => {
    expect(ageBucketPure("2026-12-15", "2026-12-15")).toBe("d0_30");
    expect(ageBucketPure("2026-11-15", "2026-12-15")).toBe("d0_30");
    expect(ageBucketPure("2026-11-14", "2026-12-15")).toBe("d31_60");
    expect(ageBucketPure("2026-10-16", "2026-12-15")).toBe("d31_60");
    expect(ageBucketPure("2026-10-15", "2026-12-15")).toBe("d61_90");
    expect(ageBucketPure("2026-09-15", "2026-12-15")).toBe("d90p");
  });
});
