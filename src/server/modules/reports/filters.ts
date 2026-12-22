import "server-only";
import { z } from "zod";
import { AppError } from "../../errors";
import { addDaysISO, isoToDbDate, isValidISODate, monthStartISO, todayISO } from "@/lib/dates";

/** OD-29: a report covers at most 24 calendar months. */
export const REPORT_MAX_MONTHS = 24;
const id = z.string().max(40).optional().transform((v) => v || undefined);

/** One filter schema for every report; a report uses the filters its definition names. */
export const reportQuery = z.object({
  from: z.string().max(10).optional(), to: z.string().max(10).optional(),
  compare: z.enum(["previous", "year"]).optional().catch(undefined),
  channel: z.enum(["WHOLESALE", "RETAIL"]).optional().catch(undefined),
  repId: id, areaId: id, categoryId: id, brandId: id, accountId: id, supplierId: id,
  asOf: z.string().max(10).optional(),
  days: z.coerce.number().int().min(1).max(3650).optional().catch(undefined),
});
export type ReportQuery = z.infer<typeof reportQuery>;
export type FilterKey = "period" | "compare" | "channel" | "rep" | "area" | "category" | "brand" | "account" | "supplier" | "asOf" | "days";

const bad = (field: string, msg: string) => new AppError("VALIDATION_ERROR", msg, { fieldErrors: { [field]: [msg] } });

/** The day of a balance report: today by default, never in the future. */
export function reportDay(q: { asOf?: string }) {
  const day = q.asOf || todayISO();
  if (!isValidISODate(day)) throw bad("asOf", "Enter a valid date");
  if (day > todayISO()) throw bad("asOf", "The date cannot be in the future");
  return day;
}

/** Default: this month to today. */
export function reportRange(q: { from?: string; to?: string }) {
  const to = q.to || todayISO();
  if (!isValidISODate(to)) throw bad("to", "Enter a valid date");
  const from = q.from || monthStartISO(to);
  if (!isValidISODate(from)) throw bad("from", "Enter a valid date");
  if (from > to) throw bad("to", "To must be on or after From");
  const month = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7));
  if (month(to) - month(from) + 1 > REPORT_MAX_MONTHS) throw bad("from", `Choose at most ${REPORT_MAX_MONTHS} months`);
  return { from, to };
}

const yearBack = (iso: string) => {
  const back = `${Number(iso.slice(0, 4)) - 1}${iso.slice(4)}`;
  return isValidISODate(back) ? back : `${back.slice(0, 8)}28`; // 29 February
};

/** The period to compare with: the same number of days just before, or the same dates one year earlier. */
export function comparisonRange(r: { from: string; to: string }, kind: "previous" | "year") {
  if (kind === "year") return { from: yearBack(r.from), to: yearBack(r.to) };
  const days = Math.round((isoToDbDate(r.to).getTime() - isoToDbDate(r.from).getTime()) / 86_400_000) + 1;
  return { from: addDaysISO(r.from, -days), to: addDaysISO(r.from, -1) };
}
