import "server-only";
import type { Db } from "../db";
import { AppError } from "../errors";
import { isoToDbDate, dbDateToISO, formatDate } from "@/lib/dates";

/**
 * Financial year containing the date; it must be open and the date must be after the year's lock
 * date (period lock, owner decision D2). The database checks the same on every journal entry and
 * stock movement (migration 20261219000300).
 *
 * `allowLocked` is used only by the year-end closing entry, which is dated the last day of a year that
 * is already locked through that day (the database lets it through only with an approved close).
 */
export async function openFinancialYearFor(db: Db, dateISO: string, opts: { allowLocked?: boolean } = {}) {
  const d = isoToDbDate(dateISO);
  const fy = await db.financialYear.findFirst({ where: { startDate: { lte: d }, endDate: { gte: d } } });
  if (!fy) throw new AppError("PERIOD_CLOSED", `No financial year covers ${dateISO}. Create it in Settings → Financial Years.`);
  if (fy.isClosed) throw new AppError("PERIOD_CLOSED", `Financial year ${fy.name} is closed`);
  if (!opts.allowLocked && fy.lockedThrough && d.getTime() <= fy.lockedThrough.getTime()) {
    throw lockedError(dbDateToISO(fy.lockedThrough));
  }
  return fy;
}

/**
 * Stock documents check the lock before planning (the stock engine), so a locked date is refused
 * with a clear message before any row is locked or written.
 */
export async function assertPeriodOpen(db: Db, dateISO: string) {
  const d = isoToDbDate(dateISO);
  const fy = await db.financialYear.findFirst({ where: { startDate: { lte: d }, endDate: { gte: d } } });
  if (!fy) return; // the journal of the document reports the missing year
  if (fy.isClosed) throw new AppError("PERIOD_CLOSED", `Financial year ${fy.name} is closed`);
  if (fy.lockedThrough && d.getTime() <= fy.lockedThrough.getTime()) throw lockedError(dbDateToISO(fy.lockedThrough));
}

/** True when the date is in an open year and after its lock date (used to pick a reversal date, D8). */
export async function isPeriodOpen(db: Db, dateISO: string) {
  const d = isoToDbDate(dateISO);
  const fy = await db.financialYear.findFirst({ where: { startDate: { lte: d }, endDate: { gte: d } } });
  return !!fy && !fy.isClosed && !(fy.lockedThrough && d.getTime() <= fy.lockedThrough.getTime());
}

export function lockedError(lockedThroughISO: string) {
  return new AppError("PERIOD_CLOSED", `The books are locked through ${formatDate(lockedThroughISO)}. Use a later date.`, { code: "PERIOD_LOCKED", lockedThrough: lockedThroughISO });
}
