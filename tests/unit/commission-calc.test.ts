import { describe, expect, it } from "vitest";
import { collectedValueByDate, commissionAmount, monthBounds, statementLines, type CommissionEvent } from "@/lib/commission-calc";
import { dec } from "@/lib/money";

const ev = (date: string, kind: CommissionEvent["kind"], amount: string, saleId = "s1"): CommissionEvent => ({ saleId, date, kind, amount });
const rate = (r: string) => () => ({ id: "r", rate: r });
const fmt = (m: Map<string, { toFixed: (n: number) => string }>) => [...m].map(([d, v]) => [d, v.toFixed(2)]);

describe("commission-calc (§19 G1, G2, G9)", () => {
  it("G1: min(A, N − C): collections cover goods first; delivery / VAT never count", () => {
    // Goods 1,000; grand total 1,050 (delivery 50): 1,050 collected → 1,000 commissionable.
    expect(fmt(collectedValueByDate("1000", [ev("2026-10-03", "ALLOCATION", "1050")]))).toEqual([["2026-10-03", "1000.00"]]);
    expect(fmt(collectedValueByDate("1000", [ev("2026-10-03", "ALLOCATION", "600")]))).toEqual([["2026-10-03", "600.00"]]);
  });

  it("G2 example: 1,000 / 500 paid / 200 returned to the account / 300 paid → 800", () => {
    const v = collectedValueByDate("1000", [ev("2026-10-03", "ALLOCATION", "500"), ev("2026-10-04", "RETURN", "200"), ev("2026-10-05", "ALLOCATION", "300")]);
    expect(fmt(v)).toEqual([["2026-10-03", "500.00"], ["2026-10-04", "500.00"], ["2026-10-05", "800.00"]]);
  });

  it("a return of paid goods and a collection reversal lower the value; never below zero", () => {
    const v = collectedValueByDate("1000", [ev("2026-10-03", "ALLOCATION", "1000"), ev("2026-11-03", "RETURN", "200"), ev("2026-11-04", "ALLOCATION_REVERSAL", "-1000")]);
    expect(fmt(v)).toEqual([["2026-10-03", "1000.00"], ["2026-11-03", "800.00"], ["2026-11-04", "0.00"]]);
  });

  describe("G2 correction (17-12-2026): F = cash refunds only, value = max(0, min(A − F, N − C))", () => {
    const ret = (date: string, total: string, refund: string): CommissionEvent => ({ saleId: "s1", date, kind: "RETURN", amount: total, refund });
    it("AR-only return: F unchanged, value unchanged", () => {
      expect(fmt(collectedValueByDate("1000", [ev("2026-10-03", "ALLOCATION", "500"), ret("2026-10-04", "200", "0"), ev("2026-10-05", "ALLOCATION", "300")])))
        .toEqual([["2026-10-03", "500.00"], ["2026-10-04", "500.00"], ["2026-10-05", "800.00"]]);
    });
    it("cash refund of collected goods lowers the value once", () => {
      expect(fmt(collectedValueByDate("1000", [ev("2026-10-03", "ALLOCATION", "1000"), ret("2026-10-06", "200", "200")])))
        .toEqual([["2026-10-03", "1000.00"], ["2026-10-06", "800.00"]]);
    });
    it("a refund stays deducted when another collection is reversed later (no refund forgotten, none deducted twice)", () => {
      const v = collectedValueByDate("1000", [
        ev("2026-10-01", "ALLOCATION", "500"), ev("2026-10-02", "ALLOCATION", "500"), ret("2026-10-03", "200", "200"),
        ev("2026-10-04", "ALLOCATION_REVERSAL", "-500"), ev("2026-10-05", "ALLOCATION", "300"),
      ]);
      expect(fmt(v)).toEqual([["2026-10-01", "500.00"], ["2026-10-02", "1000.00"], ["2026-10-03", "800.00"], ["2026-10-04", "300.00"], ["2026-10-05", "600.00"]]);
    });
    it("account credit beyond the unpaid balance is not in F: it lowers the value through N − C only, and only once", () => {
      // ৳500 + ৳400 paid; a ৳200 return without refund: ৳100 reduces the unpaid balance, ৳100 becomes account credit.
      const v = collectedValueByDate("1000", [
        ev("2026-10-01", "ALLOCATION", "500"), ev("2026-10-02", "ALLOCATION", "400"), ret("2026-10-03", "200", "0"),
        ev("2026-10-04", "ALLOCATION_REVERSAL", "-400"), ev("2026-10-05", "ALLOCATION", "300"),
      ]);
      expect(fmt(v)).toEqual([["2026-10-01", "500.00"], ["2026-10-02", "900.00"], ["2026-10-03", "800.00"], ["2026-10-04", "500.00"], ["2026-10-05", "800.00"]]);
    });
    it("multiple and partial returns, with and without refund", () => {
      const v = collectedValueByDate("1000", [
        ev("2026-09-05", "ALLOCATION", "600"), ret("2026-09-20", "200", "0"), ev("2026-10-02", "ALLOCATION", "200"),
        ret("2026-10-15", "300", "300"), ret("2026-11-05", "100", "100"),
      ]);
      expect(fmt(v)).toEqual([["2026-09-05", "600.00"], ["2026-09-20", "600.00"], ["2026-10-02", "800.00"], ["2026-10-15", "500.00"], ["2026-11-05", "400.00"]]);
    });
    it("never below zero (a refund event dated before the collection that funded it)", () => {
      expect(fmt(collectedValueByDate("1000", [ret("2026-10-01", "200", "200"), ev("2026-10-02", "ALLOCATION", "1000")])))
        .toEqual([["2026-10-01", "0.00"], ["2026-10-02", "800.00"]]);
    });
  });

  it("G9: base × rate ÷ 100, half up to 0.01, signed", () => {
    expect(commissionAmount(dec("0.60"), "1.25").toFixed(2)).toBe("0.01"); // 0.0075
    expect(commissionAmount(dec("-0.60"), "1.25").toFixed(2)).toBe("-0.01");
    expect(commissionAmount(dec("0.20"), "2.5").toFixed(2)).toBe("0.01"); // 0.005
    expect(commissionAmount(dec("20000"), "2").toFixed(2)).toBe("400.00");
  });

  it("lines: change of value per date minus what posted statements counted; earlier dates are prior-period lines", () => {
    const events = [ev("2026-09-03", "ALLOCATION", "1000"), ev("2026-09-21", "ALLOCATION", "400", "s2"), ev("2026-10-04", "ALLOCATION_REVERSAL", "-1000")];
    const sales = new Map([["s1", { goodsValue: "1000" }], ["s2", { goodsValue: "400" }]]);
    const { lines, missingRuleDates } = statementLines({
      monthStart: "2026-10-01", periodEnd: "2026-10-31", sales, events, counted: [{ saleId: "s1", date: "2026-09-03", base: "1000" }], ruleAt: rate("2.5"),
    });
    expect(missingRuleDates).toEqual([]);
    expect(lines.map((l) => [l.saleId, l.date, l.base.toFixed(2), l.amount.toFixed(2), l.priorPeriod])).toEqual([
      ["s1", "2026-10-04", "-1000.00", "-25.00", false],
      ["s2", "2026-09-21", "400.00", "10.00", true],
    ]);
  });

  it("events after the period end are ignored; dates without a rule are reported (G5)", () => {
    const r = statementLines({
      monthStart: "2026-10-01", periodEnd: "2026-10-31", sales: new Map([["s1", { goodsValue: "1000" }]]),
      events: [ev("2026-10-03", "ALLOCATION", "300"), ev("2026-11-02", "ALLOCATION", "300")], counted: [], ruleAt: () => null,
    });
    expect([r.lines, r.missingRuleDates]).toEqual([[], ["2026-10-03"]]);
  });

  it("monthBounds", () => {
    expect(monthBounds("2026-02")).toEqual({ monthStart: "2026-02-01", periodEnd: "2026-02-28" });
    expect(monthBounds("2028-02")).toEqual({ monthStart: "2028-02-01", periodEnd: "2028-02-29" });
    expect(monthBounds("2026-12")).toEqual({ monthStart: "2026-12-01", periodEnd: "2026-12-31" });
  });
});
