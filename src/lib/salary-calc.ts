/**
 * Phase 5 Step 6c — pure salary rules (docs/PHASE5_STEP6C_PLAN.md; parent plan §6). No database access, so these are
 * unit-tested directly. Money is decimal (no float); there is no proration and so no rounding step (S4).
 */
import { D, dec, moneyStr, type DecimalInput } from "./money";

/** The first and last calendar day of a month "YYYY-MM". */
export function salaryMonthBounds(month: string): { monthStart: string; periodEnd: string } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { monthStart: `${month}-01`, periodEnd: `${month}-${String(last).padStart(2, "0")}` };
}

/** The day after an ISO date. */
export function nextDayISO(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** P7 (C1, S3): a month's salary is approved only after the month has ended — from the 1st of the next month. */
export function salaryMonthClosed(periodEnd: string, todayISO: string): boolean {
  return todayISO > periodEnd;
}

/** P7: the first day on which the month's sheet may be approved. */
export function approvableFrom(periodEnd: string): string {
  return nextDayISO(periodEnd);
}

export type EligibilityInput = { joinDate: string | null; exitDate: string | null };

/** S5: joined by the month's last day and not left before its first day (no join date → not eligible). */
export function eligibleForMonth(e: EligibilityInput, monthStart: string, periodEnd: string): boolean {
  return !!e.joinDate && e.joinDate <= periodEnd && (!e.exitDate || e.exitDate >= monthStart);
}

/**
 * OD-6 (owner approved 20-12-2026): an active employee excluded only because the join date is missing or an old exit
 * date lies before the month is listed under "Not included — check join / exit date" (display only).
 */
export function needsDateCheck(e: EligibilityInput & { status: string }, monthStart: string, periodEnd: string): boolean {
  if (e.status !== "ACTIVE" || eligibleForMonth(e, monthStart, periodEnd)) return false;
  return !e.joinDate || (!!e.exitDate && e.exitDate < monthStart);
}

export type ComponentAmount = { type: "ALLOWANCE" | "DEDUCTION"; amount: DecimalInput };

/** B4 / M7: net = gross + allowances − deductions. Returns strings with 2 decimals and whether net is negative. */
export function lineTotals(gross: DecimalInput, components: ComponentAmount[]) {
  let a = new D(0);
  let d = new D(0);
  for (const c of components) {
    if (c.type === "ALLOWANCE") a = a.plus(dec(c.amount));
    else d = d.plus(dec(c.amount));
  }
  const net = dec(gross).plus(a).minus(d);
  return { allowances: moneyStr(a), deductions: moneyStr(d), net: moneyStr(net), negative: net.lt(0) };
}

/** P1 = S10: at or below the threshold a direct reversal, strictly above it an approval request. */
export function reversalNeedsApproval(total: DecimalInput, threshold: DecimalInput): boolean {
  return dec(total).gt(dec(threshold));
}

/** "2026-11-01" → "Nov 2026". */
export function monthLabel(monthStart: string): string {
  const [y, m] = monthStart.split("-").map(Number);
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${y}`;
}
