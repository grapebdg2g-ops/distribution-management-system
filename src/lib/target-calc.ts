import { D, dec, type Dec } from "./money";

/**
 * Phase 5 Step 5 — target achievement (docs/PHASE5_PLAN.md M4, B8; docs/PHASE5_STEP5_PLAN.md §4, T1, T2, T10, T15, U1, U2).
 * Pure functions over posted facts read by the shared query layer (src/server/modules/sr/posted-activity.ts).
 *
 *  Sales achievement (R, M)      = Σ goods value of R's posted invoices dated in M
 *                                − Σ goods value of R's invoices whose reversal is dated in M     (T2)
 *                                − Σ total of posted returns on R's invoices dated in M            (B8)
 *  Collection achievement (R, M) = Σ allocations to R's invoices dated in M (whoever collected; C1)
 *                                − Σ those allocations whose collection's reversal is dated in M  (T2)
 *  Goods value = subtotal − invoice discount (T1: no VAT, delivery charge or round-off). Returns and refunds never reduce
 *  collection achievement (§4 M3). Every amount counts on its own document date (U1). Nothing is floored (U2).
 */

export type Measure = "SALES" | "COLLECTIONS";
export type AchievementKind = "INVOICE" | "INVOICE_REVERSAL" | "RETURN" | "ALLOCATION" | "COLLECTION_REVERSAL";

export type InvoiceFact = { id: string; date: string; goods: string; reversedOn: string | null };
export type AllocationFact = { paymentId: string; saleId: string; amount: string; date: string; reversedOn: string | null };
export type ReturnFact = { id: string; saleId: string; total: string; date: string };

export type AchievementLine = {
  measure: Measure; kind: AchievementKind; date: string; amount: string; saleId: string; paymentId: string | null; returnId: string | null;
};

const SALES_KINDS: AchievementKind[] = ["INVOICE", "INVOICE_REVERSAL", "RETURN"];
const ORDER: AchievementKind[] = ["INVOICE", "INVOICE_REVERSAL", "RETURN", "ALLOCATION", "COLLECTION_REVERSAL"];

/** The month ("YYYY-MM") of an ISO date. */
export const monthOfISO = (iso: string) => iso.slice(0, 7);

/** Months from `from` to `to` inclusive ("YYYY-MM"); `[]` when `to` is before `from`. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

/** The month `by` months after ("YYYY-MM"). */
export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const t = y * 12 + (m - 1) + by;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}

/** Every signed amount behind achievement, dated, between `from` and `to` (ISO dates, inclusive). */
export function achievementLines(f: { invoices: InvoiceFact[]; allocations: AllocationFact[]; returns: ReturnFact[] }, from: string, to: string): AchievementLine[] {
  const inRange = (d: string | null): d is string => !!d && d >= from && d <= to;
  const out: AchievementLine[] = [];
  for (const s of f.invoices) {
    if (inRange(s.date)) out.push({ measure: "SALES", kind: "INVOICE", date: s.date, amount: dec(s.goods).toFixed(2), saleId: s.id, paymentId: null, returnId: null });
    if (inRange(s.reversedOn)) out.push({ measure: "SALES", kind: "INVOICE_REVERSAL", date: s.reversedOn, amount: dec(s.goods).negated().toFixed(2), saleId: s.id, paymentId: null, returnId: null });
  }
  for (const r of f.returns) {
    if (inRange(r.date)) out.push({ measure: "SALES", kind: "RETURN", date: r.date, amount: dec(r.total).negated().toFixed(2), saleId: r.saleId, paymentId: null, returnId: r.id });
  }
  for (const a of f.allocations) {
    if (inRange(a.date)) out.push({ measure: "COLLECTIONS", kind: "ALLOCATION", date: a.date, amount: dec(a.amount).toFixed(2), saleId: a.saleId, paymentId: a.paymentId, returnId: null });
    if (inRange(a.reversedOn)) out.push({ measure: "COLLECTIONS", kind: "COLLECTION_REVERSAL", date: a.reversedOn, amount: dec(a.amount).negated().toFixed(2), saleId: a.saleId, paymentId: a.paymentId, returnId: null });
  }
  return out.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind)));
}

export type MonthAchievement = { sales: Dec; collections: Dec; lines: number };

/** Sales and collection achievement per month ("YYYY-MM") of the given lines. */
export function achievementByMonth(lines: AchievementLine[]): Map<string, MonthAchievement> {
  const out = new Map<string, MonthAchievement>();
  for (const l of lines) {
    const k = monthOfISO(l.date);
    const cur = out.get(k) ?? { sales: new D(0), collections: new D(0), lines: 0 };
    if (SALES_KINDS.includes(l.kind)) cur.sales = cur.sales.plus(dec(l.amount));
    else cur.collections = cur.collections.plus(dec(l.amount));
    cur.lines += 1;
    out.set(k, cur);
  }
  return out;
}

/** Achieved ÷ target × 100, half up to 2 decimals (T15); `null` (shown "—") when there is no target or it is zero (T10). Negative stays negative (U2). */
export function achievementPercent(achieved: Dec | string, target: Dec | string | null): string | null {
  if (target === null) return null;
  const t = dec(target);
  if (t.isZero()) return null;
  return dec(achieved).times(100).div(t).toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2);
}

/** Achieved − target; `null` when no target is set. */
export function achievementVariance(achieved: Dec | string, target: Dec | string | null): string | null {
  return target === null ? null : dec(achieved).minus(dec(target)).toFixed(2);
}

/** First and last day of a month ("YYYY-MM"). */
export function monthStartEnd(month: string): { start: string; end: string } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { start: `${month}-01`, end: `${month}-${String(last).padStart(2, "0")}` };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-02" → "Feb 2026". */
export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

/** One month's progress of the SR / DSRs that have a target (dashboard). */
export type TargetProgress = {
  month: string; withTarget: number; withoutTarget: number;
  sales: { achieved: string; target: string; percent: string | null }; collections: { achieved: string; target: string; percent: string | null };
};
