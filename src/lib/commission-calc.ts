import { D, dec, money, type Dec } from "./money";

/**
 * Commission statement lines (docs/PHASE5_PLAN.md M3, §19 G1–G3, G9). Pure: no database access, so the service
 * and the tests share one implementation.
 *
 * For one invoice, from the events known so far (allocations of collections, their reversals, posted returns):
 *   commissionable collected value on a date = max(0, min(A − F, N − C))
 *     A = collections allocated up to that date (reversed ones removed on the reversal's date),
 *     F = cash refunded by posted returns up to that date (the return's stored `refundAmount`) — cash refunds only,
 *     N = goods value after discounts (subtotal − invoice discount): VAT, delivery charge and round-off never count,
 *     C = goods credit of returns posted up to that date.
 * Collections cover the goods value first (G1). A return that only reduces what is still unpaid changes neither F nor
 * the value; account credit beyond the unpaid balance lowers the value only through N − C; a cash refund lowers it
 * exactly once, through F, and stays deducted when another collection of the invoice is reversed later (G2, owner's
 * correction of 17-12-2026).
 * The statement line for an invoice and date = the change of that value on that date − what earlier posted statements
 * already counted for that invoice and date. Lines dated before the statement's month are prior-period lines (G4).
 * Each line uses the rule in force on its date (G3); amount = base × rate ÷ 100 rounded half up to 0.01 (G9).
 */

export type CommissionEventKind = "ALLOCATION" | "ALLOCATION_REVERSAL" | "RETURN";
/** `refund` (RETURN events only): the cash refunded by that return, from the posted return's `refundAmount`. */
export type CommissionEvent = { saleId: string; date: string; kind: CommissionEventKind; amount: string; refund?: string };
export type CountedLine = { saleId: string; date: string; base: string };
export type RuleAt = (date: string) => { id: string; rate: string } | null;
export type CalcLine = { saleId: string; date: string; priorPeriod: boolean; base: Dec; ruleId: string; rate: string; amount: Dec };

export function commissionAmount(base: Dec, rate: string): Dec {
  return money(base.times(dec(rate)).div(100));
}

/** Commissionable collected value of one invoice after each event date (ascending dates). */
export function collectedValueByDate(goodsValue: string, events: CommissionEvent[]): Map<string, Dec> {
  const n = dec(goodsValue);
  const byDate = new Map<string, CommissionEvent[]>();
  for (const e of events) byDate.set(e.date, [...(byDate.get(e.date) ?? []), e]);
  let a = new D(0);
  let c = new D(0);
  let f = new D(0);
  const out = new Map<string, Dec>();
  for (const d of [...byDate.keys()].sort()) {
    for (const e of byDate.get(d)!) {
      if (e.kind === "RETURN") { c = c.plus(dec(e.amount)); f = f.plus(dec(e.refund ?? "0")); }
      else a = a.plus(dec(e.amount));
    }
    out.set(d, D.max(D.min(a.minus(f), n.minus(c)), 0));
  }
  return out;
}

export function statementLines(args: {
  monthStart: string;
  periodEnd: string;
  sales: Map<string, { goodsValue: string }>;
  events: CommissionEvent[]; // every event known: counted by earlier posted statements and new ones
  counted: CountedLine[]; // lines of earlier posted statements
  ruleAt: RuleAt;
}): { lines: CalcLine[]; missingRuleDates: string[] } {
  const evBySale = new Map<string, CommissionEvent[]>();
  for (const e of args.events) if (e.date <= args.periodEnd) evBySale.set(e.saleId, [...(evBySale.get(e.saleId) ?? []), e]);
  const countedBy = new Map<string, Dec>();
  for (const l of args.counted) {
    const k = `${l.saleId}|${l.date}`;
    countedBy.set(k, (countedBy.get(k) ?? new D(0)).plus(dec(l.base)));
  }
  const saleIds = new Set([...evBySale.keys(), ...args.counted.map((l) => l.saleId)]);
  const lines: CalcLine[] = [];
  const missing = new Set<string>();
  for (const saleId of [...saleIds].sort()) {
    const sale = args.sales.get(saleId);
    if (!sale) continue;
    const values = collectedValueByDate(sale.goodsValue, evBySale.get(saleId) ?? []);
    const dates = new Set([...values.keys(), ...args.counted.filter((l) => l.saleId === saleId).map((l) => l.date)]);
    let prev = new D(0);
    let current = new D(0);
    for (const d of [...dates].sort()) {
      if (values.has(d)) current = values.get(d)!;
      const base = current.minus(prev).minus(countedBy.get(`${saleId}|${d}`) ?? 0);
      prev = current;
      if (base.isZero()) continue;
      const rule = args.ruleAt(d);
      if (!rule) { missing.add(d); continue; }
      lines.push({ saleId, date: d, priorPeriod: d < args.monthStart, base: money(base), ruleId: rule.id, rate: rule.rate, amount: commissionAmount(money(base), rule.rate) });
    }
  }
  return { lines, missingRuleDates: [...missing].sort() };
}

/** "2026-11" → first and last day. */
export function monthBounds(month: string): { monthStart: string; periodEnd: string } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { monthStart: `${month}-01`, periodEnd: `${month}-${String(last).padStart(2, "0")}` };
}
