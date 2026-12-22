import { test, expect } from "@playwright/test";
import pg from "pg";

/**
 * Phase 5 Step 10c (docs/PHASE5_STEP10_PLAN.md §11): direct SQL on the documents the browser tests left behind. For every
 * Phase 5 record table, each column of each row state is changed, rows are deleted, the table is truncated and a copy
 * of a row is inserted under new numbers. Every attempt runs in its own transaction, is checked as at commit, and is
 * rolled back. Only the columns listed in ALLOWED may change: the application edits them too.
 */
const E2E_DB = process.env.E2E_DATABASE_URL ?? (process.env.TEST_DATABASE_URL ?? "").replace(/dms_test(\b|$)/, "dms_e2e");

const TABLES = [
  "commission_payment_reversals", "commission_payments", "commission_rules", "commission_statement_events", "commission_statement_lines",
  "commission_statements", "customer_rep_assignments", "employee_salary_structure_components", "employee_salary_structures", "field_collections",
  "message_batches", "message_templates", "sms_logs", "salary_payment_reversals", "salary_payments", "salary_sheet_editors",
  "salary_sheet_line_components", "salary_sheet_lines", "salary_sheets", "sales_targets", "sr_adjustment_reversals", "sr_deposits", "sr_write_offs",
];
/**
 * A current target stays editable until its month is frozen (T4). Editors of a salary sheet (S7): the time of the last
 * edit moves with each edit; a name can be added, which can only stop that person from approving, never let them
 * (docs/PHASE5_STEP10_PLAN.md §11.3, OD-40).
 */
const ALLOWED = ["salary_sheet_editors INSERT", "sales_targets.salesTarget", "sales_targets.collectionTarget", "sales_targets.note", "sales_targets.updatedAt", "salary_sheet_editors.lastEditAt"];

test("Phase 5 records cannot be changed, deleted, emptied or forged with direct SQL", async () => {
  test.setTimeout(120_000);
  expect(new URL(E2E_DB).pathname).toMatch(/e2e/i);
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const rows = async <T extends pg.QueryResultRow>(sql: string, args: unknown[] = []) => (await db.query<T>(sql, args)).rows;
  /** null when the database accepted the statement; "" when it touched no row. */
  const attack = async (sql: string): Promise<string | null> => {
    await db.query("BEGIN");
    try {
      const r = await db.query(sql);
      if (r.command !== "TRUNCATE" && !r.rowCount) return "";
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      return null;
    } catch (e) { return (e as Error).message; } finally { await db.query("ROLLBACK"); }
  };
  const accepted: string[] = [], untouched: string[] = [], unguarded: string[] = [];
  const check = (what: string, result: string | null) => {
    if (result === null) accepted.push(what);
    else if (result === "") untouched.push(what);
    else if (!/DMS_/.test(result)) unguarded.push(`${what}: ${result}`);
  };
  try {
    const fks = new Map((await rows<{ t: string; c: string; rt: string; rc: string }>(
      `SELECT c.conrelid::regclass::text AS t, a.attname AS c, c.confrelid::regclass::text AS rt, f.attname AS rc FROM pg_constraint c
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1] JOIN pg_attribute f ON f.attrelid = c.confrelid AND f.attnum = c.confkey[1]
        WHERE c.contype = 'f' AND array_length(c.conkey, 1) = 1`)).map((x) => [`${x.t}.${x.c}`, x]));
    for (const t of TABLES) {
      const cols = await rows<{ c: string; type: string; udt: string }>(
        `SELECT column_name AS c, data_type AS type, udt_name AS udt FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [t]);
      const unique = new Set((await rows<{ c: string }>(
        `SELECT DISTINCT a.attname AS c FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) WHERE i.indisunique AND i.indrelid = $1::regclass`, [`"${t}"`])).map((x) => x.c));
      const states = cols.some((x) => x.c === "status") ? (await rows<{ s: string }>(`SELECT DISTINCT "status"::text AS s FROM "${t}"`)).map((x) => `"status"::text = '${x.s}'`) : ["true"];
      expect((await rows(`SELECT 1 FROM "${t}" LIMIT 1`)).length, `${t} has a row to attack`).toBe(1);
      for (const where of states) {
        check(`${t} DELETE`, await attack(`DELETE FROM "${t}" WHERE ${where}`));
        for (const { c, type, udt } of cols) {
          const x = `"${c}"`, fk = fks.get(`${t}.${c}`);
          const value = fk ? `COALESCE((SELECT r."${fk.rc}" FROM ${fk.rt} r WHERE r."${fk.rc}" IS DISTINCT FROM "${t}".${x} LIMIT 1), 'x')`
            : ["numeric", "integer", "bigint"].includes(type) ? `COALESCE(${x}, 0) + 1`
            : type === "boolean" ? `NOT ${x}`
            : type === "date" ? `COALESCE(${x}, DATE '2026-08-01') + 1`
            : type.startsWith("timestamp") ? `COALESCE(${x}, now()::timestamp) + interval '1 day'`
            : type === "USER-DEFINED" ? `(SELECT e.enumlabel::"${udt}" FROM pg_enum e JOIN pg_type y ON y.oid = e.enumtypid WHERE y.typname = '${udt}' AND e.enumlabel IS DISTINCT FROM "${t}".${x}::text ORDER BY e.enumsortorder LIMIT 1)`
            : type === "ARRAY" ? `${x} || ARRAY[(SELECT ${udt === "_text" ? "'x'" : `e.enumlabel::"${udt.slice(1)}" FROM pg_enum e JOIN pg_type y ON y.oid = e.enumtypid WHERE y.typname = '${udt.slice(1)}' LIMIT 1`})]`
            : type.startsWith("json") ? `'{"x": 1}'` : `COALESCE(${x}, '') || 'x'`;
          check(`${t}.${c}`, await attack(`UPDATE "${t}" SET ${x} = ${value} WHERE ${where}`));
        }
      }
      check(`${t} TRUNCATE`, await attack(`TRUNCATE "${t}" CASCADE`));
      // A forged copy: new id and new numbers, so that no unique index refuses it before the guard's rules do.
      const fresh = cols.filter((x) => x.c === "id" || (unique.has(x.c) && x.type === "text" && !fks.has(`${t}.${x.c}`))).map((x) => `'${x.c}', 'FORGED-1'`);
      // One-to-one links (journal, approval) point to another existing record, so the guard has to judge the link itself.
      for (const c of unique) {
        const fk = fks.get(`${t}.${c}`);
        if (fk && ["journal_entries", "approval_requests"].includes(fk.rt)) fresh.push(`'${c}', (SELECT r."${fk.rc}" FROM ${fk.rt} r WHERE r."${fk.rc}" NOT IN (SELECT "${c}" FROM "${t}" WHERE "${c}" IS NOT NULL) LIMIT 1)`);
      }
      const forged = await attack(`INSERT INTO "${t}" SELECT (jsonb_populate_record(x, jsonb_build_object(${fresh.join(", ")}))).* FROM "${t}" x LIMIT 1`);
      check(`${t} INSERT`, forged);
    }
  } finally { await db.end(); }
  expect([...new Set(accepted)].filter((x) => !ALLOWED.includes(x))).toEqual([]);
  expect(untouched).toEqual([]);
  // Refused by a constraint before any guard: an ended assignment names who and why; a customer has one active rep (P5-Q4).
  expect(unguarded.filter((x) => !/^customer_rep_assignments.*(cra_reasons|customer_rep_assignments_one_active)/.test(x))).toEqual([]);
});
