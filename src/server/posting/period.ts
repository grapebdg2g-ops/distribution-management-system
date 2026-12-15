import "server-only";
import type { Db } from "../db";
import { AppError } from "../errors";
import { isoToDbDate } from "@/lib/dates";

/** Financial year containing the date; must be open. */
export async function openFinancialYearFor(db: Db, dateISO: string) {
  const d = isoToDbDate(dateISO);
  const fy = await db.financialYear.findFirst({ where: { startDate: { lte: d }, endDate: { gte: d } } });
  if (!fy) throw new AppError("PERIOD_CLOSED", `No financial year covers ${dateISO}. Create it in Settings → Financial Years.`);
  if (fy.isClosed) throw new AppError("PERIOD_CLOSED", `Financial year ${fy.name} is closed`);
  return fy;
}
