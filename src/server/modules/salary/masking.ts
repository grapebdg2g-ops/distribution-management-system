import "server-only";
import { prisma, type Db } from "../../db";
import { can, type AuthContext } from "../../auth/session";
import { D, dec, moneyStr, type Dec } from "@/lib/money";
import { dbDateToISO } from "@/lib/dates";
import { SALARY_PAYMENT_ENTITY, SALARY_SHEET_ENTITY, SALARY_SHEET_REVERSAL_ENTITY, SALARY_STRUCTURE_ENTITY } from "./shared";

/**
 * Phase 5 Step 6e (docs/PHASE5_STEP6E_PLAN.md §4; S11, P6, C4, Q4): salary masking for users without salary:VIEW.
 * Masking follows the permission, never role names. It runs in the services, before data reaches a page, a JSON
 * response or a CSV writer. Nothing is stored. A salary entry is what the database's dms_is_salary_entry() says
 * (6a: source SALARY / SALARY_PAYMENT, or a REVERSAL of one), so the database, db:verify and the application
 * share one rule.
 */
export const SALARY_RESTRICTED = "Salary — restricted";

/** True when the viewer may see employee-wise salary data. */
export const seesSalary = (auth: AuthContext) => can(auth, "salary", "VIEW");

/** Audit entities whose entries are salary data (§4.4). */
export const SALARY_REPORT_ENTITY = "SalaryReport";
export const SALARY_AUDIT_ENTITIES: readonly string[] = [SALARY_SHEET_ENTITY, SALARY_SHEET_REVERSAL_ENTITY, SALARY_STRUCTURE_ENTITY, SALARY_PAYMENT_ENTITY, SALARY_REPORT_ENTITY];

/** The salary entries among these journal entry ids, by dms_is_salary_entry(). */
export async function salaryEntryIds(ids: string[], db: Db = prisma): Promise<Set<string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Set();
  const rows = await db.$queryRaw<{ id: string }[]>`SELECT x AS id FROM unnest(${unique}::text[]) AS x WHERE dms_is_salary_entry(x)`;
  return new Set(rows.map((r) => r.id));
}

/** The journal lines among these line ids that belong to a salary entry, by dms_is_salary_entry(). */
export async function salaryLineIds(lineIds: string[], db: Db = prisma): Promise<Set<string>> {
  if (!lineIds.length) return new Set();
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT l."id" FROM "journal_entry_lines" l WHERE l."id" = ANY(${lineIds}::text[]) AND dms_is_salary_entry(l."journalEntryId")`;
  return new Set(rows.map((r) => r.id));
}

/** A ledger as generalLedger() returns it, masked for a viewer without salary:VIEW (§4.2); unchanged otherwise. */
export async function maskLedger<G extends { account: { normalBalance: "DEBIT" | "CREDIT" }; opening: string; rows: LedgerRow[] }>(auth: AuthContext, g: G): Promise<G> {
  if (seesSalary(auth)) return g;
  const salary = await salaryLineIds(g.rows.map((r) => r.id));
  if (!salary.size) return g;
  return { ...g, rows: aggregateSalaryRows(g.rows, (r) => salary.has(r.id), g.opening, g.account.normalBalance === "DEBIT" ? 1 : -1) };
}

/** A ledger row as generalLedger() returns it. */
export type LedgerRow = {
  id: string; date: Date; entryNo: string; source: string; sourceId: string | null; narration: string; memo: string | null;
  party: string | null; debit: string; credit: string; balance: string; restricted?: boolean;
};

/**
 * P6 / S11 (§4.2): all salary lines of the ledger's account on one date become one row — `Salary — restricted`, the
 * debit and credit totals, no entry number, document, memo or party. The row stands where the day's first salary
 * line stood; running balances are recomputed from the opening balance, so each row's balance, each day's closing
 * balance and every total equal the unmasked figures.
 */
export function aggregateSalaryRows(rows: LedgerRow[], salaryEntryOf: (row: LedgerRow) => boolean, opening: string, sign: 1 | -1): LedgerRow[] {
  const out: LedgerRow[] = [];
  const groups = new Map<string, LedgerRow & { dr: Dec; cr: Dec }>();
  for (const r of rows) {
    if (!salaryEntryOf(r)) { out.push({ ...r }); continue; }
    const day = dbDateToISO(r.date);
    let g = groups.get(day);
    if (!g) {
      g = { id: `salary-${day}`, date: r.date, entryNo: "", source: "SALARY_RESTRICTED", sourceId: null, narration: SALARY_RESTRICTED, memo: null, party: null, debit: "0.00", credit: "0.00", balance: "0.00", restricted: true, dr: new D(0), cr: new D(0) };
      groups.set(day, g);
      out.push(g);
    }
    g.dr = g.dr.plus(dec(r.debit));
    g.cr = g.cr.plus(dec(r.credit));
  }
  let running = dec(opening);
  return out.map((r) => {
    const x = r as LedgerRow & { dr?: Dec; cr?: Dec };
    const row: LedgerRow = x.dr ? { id: x.id, date: x.date, entryNo: x.entryNo, source: x.source, sourceId: null, narration: x.narration, memo: null, party: null, debit: moneyStr(x.dr), credit: moneyStr(x.cr!), balance: "0.00", restricted: true } : { ...r };
    running = running.plus(dec(row.debit).minus(dec(row.credit)).times(sign));
    row.balance = moneyStr(running);
    return row;
  });
}
