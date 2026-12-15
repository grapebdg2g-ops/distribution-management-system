/**
 * Date helpers. Business dates are calendar dates in Asia/Dhaka, stored as SQL DATE.
 * Display format: DD-MM-YYYY. Wire format (API / DB params): YYYY-MM-DD.
 */
import { formatInTimeZone } from "date-fns-tz";

export const TIMEZONE = "Asia/Dhaka";
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DMY_RE = /^(\d{2})-(\d{2})-(\d{4})$/;

function valid(y: number, m: number, d: number): boolean {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Today's calendar date in Dhaka as YYYY-MM-DD. */
export function todayISO(now: Date = new Date()): string {
  return formatInTimeZone(now, TIMEZONE, "yyyy-MM-dd");
}

/** "DD-MM-YYYY" → "YYYY-MM-DD" (throws on invalid dates such as 31-02-2026). */
export function dmyToISO(dmy: string): string {
  const m = DMY_RE.exec(dmy.trim());
  if (!m) throw new Error(`Invalid date "${dmy}", expected DD-MM-YYYY`);
  const [, dd, mm, yyyy] = m;
  if (!valid(+yyyy, +mm, +dd)) throw new Error(`Invalid calendar date "${dmy}"`);
  return `${yyyy}-${mm}-${dd}`;
}

/** "YYYY-MM-DD" → "DD-MM-YYYY". */
export function isoToDMY(iso: string): string {
  const m = ISO_RE.exec(iso.trim());
  if (!m) throw new Error(`Invalid ISO date "${iso}"`);
  return `${m[3]}-${m[2]}-${m[1]}`;
}

export function isValidISODate(iso: string): boolean {
  const m = ISO_RE.exec(iso);
  return !!m && valid(+m[1], +m[2], +m[3]);
}

/** A DB DATE value (JS Date at UTC midnight) → "YYYY-MM-DD". */
export function dbDateToISO(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** "YYYY-MM-DD" → JS Date at UTC midnight, the representation Prisma uses for @db.Date. */
export function isoToDbDate(iso: string): Date {
  if (!isValidISODate(iso)) throw new Error(`Invalid ISO date "${iso}"`);
  return new Date(`${iso}T00:00:00.000Z`);
}

/** Format a DB DATE for display. */
export function formatDate(d: Date | string | null | undefined): string {
  if (!d) return "";
  const iso = typeof d === "string" ? d.slice(0, 10) : dbDateToISO(d);
  return isoToDMY(iso);
}

/** Format a timestamp in Dhaka time: "DD-MM-YYYY hh:mm a". */
export function formatDateTime(d: Date | string | null | undefined): string {
  if (!d) return "";
  return formatInTimeZone(typeof d === "string" ? new Date(d) : d, TIMEZONE, "dd-MM-yyyy hh:mm a");
}

/** Add days to an ISO date. */
export function addDaysISO(iso: string, days: number): string {
  const d = isoToDbDate(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return dbDateToISO(d);
}

/** First day of the month of an ISO date. */
export function monthStartISO(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}
