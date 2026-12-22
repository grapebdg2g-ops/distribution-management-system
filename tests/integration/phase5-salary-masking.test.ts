/**
 * Phase 5 Step 6e (docs/PHASE5_STEP6E_PLAN.md §4, §8 T1–T7): salary masking in the General Ledger, Cashbook and
 * their CSV, the dashboard and the audit-logs viewer, for users without salary:VIEW (S11, Q4, OD-11, OD-13). Totals
 * stay exact; identity and document data never leave the server. Salary viewers see the ledger unchanged.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { aggregateSalaryRows, salaryEntryIds, SALARY_RESTRICTED, type LedgerRow } from "@/server/modules/salary/masking";
import { runReport } from "@/server/modules/accounting/reports";
import { cashFlow, generalLedger } from "@/server/modules/accounting/statements";
import { getDashboard } from "@/server/modules/dashboard/queries";
import { listAuditLogs } from "@/server/modules/audit/queries";
import { call } from "../http";
import { GET as reportGet } from "@/app/api/v1/accounting/reports/[report]/route";
import { GET as auditGet } from "@/app/api/v1/audit-logs/route";
import { GET as salaryReportGet } from "@/app/api/v1/salary/reports/[report]/route";
import { POST as openingReversePost } from "@/app/api/v1/opening-balances/[journalId]/reverse/route";
import { readdirSync } from "node:fs";
import path from "node:path";
import { salaryFixture, type Who } from "../salary-6e-fixture";

let F: Awaited<ReturnType<typeof salaryFixture>>;
/** Everything that identifies a salary document or person: none of it may reach a user without salary:VIEW. */
let secrets: string[] = [];

type JsonRow = { id: string; date: string; entryNo: string; source: string; sourceId: string | null; narration: string; memo: string | null; party: string | null; debit: string; credit: string; balance: string; restricted?: boolean };
type Ledger = { opening: string; closing: string; totalDebit: string; totalCredit: string; rows: JsonRow[] };
const gl = async (who: Who, report: "general-ledger" | "cashbook", q: string) => {
  const r = await call(reportGet, `/api/v1/accounting/reports/${report}?${q}`, who, { params: { report } });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json.data as Ledger;
};
const csv = async (who: Who, report: "general-ledger" | "cashbook", q: string) => {
  const r = await call(reportGet, `/api/v1/accounting/reports/${report}?${q}&format=csv`, who, { params: { report } });
  expect(r.status).toBe(200);
  return r.text;
};
const noSecrets = (text: string) => { for (const s of secrets) expect(text, `leaked ${s}`).not.toContain(s); };

beforeAll(async () => {
  F = await salaryFixture();
  const sheets = await prisma.salarySheet.findMany({ select: { id: true, sheetNo: true, journalEntryId: true } });
  const payments = await prisma.salaryPayment.findMany({ select: { id: true, paymentNo: true, journalEntryId: true } });
  const revs = await prisma.salaryPaymentReversal.findMany({ select: { id: true, reversalNo: true, journalEntryId: true } });
  const sheetRevs = await prisma.salarySheetReversal.findMany({ select: { id: true, reversalNo: true, journalEntryId: true } });
  const journals = await prisma.journalEntry.findMany({ where: { id: { in: [...sheets, ...payments, ...revs, ...sheetRevs].map((x) => x.journalEntryId!).filter(Boolean) } }, select: { id: true, entryNo: true } });
  secrets = [
    "Test Employee", "S6E-A", "S6E-B", F.E.a, F.E.b, "CHQ-6E-SECRET-REF",
    ...sheets.flatMap((s) => [s.id, s.sheetNo]), ...payments.flatMap((p) => [p.id, p.paymentNo]),
    ...revs.flatMap((r) => [r.id, r.reversalNo]), ...sheetRevs.flatMap((r) => [r.id, r.reversalNo]), ...journals.flatMap((j) => [j.id, j.entryNo]),
  ];
});

describe("T1 classification parity with dms_is_salary_entry", () => {
  it("salary sheets, payments, both reversal kinds are salary; every other source is not", async () => {
    const all = await prisma.journalEntry.findMany({ select: { id: true, source: true, reversalOf: { select: { source: true } } } });
    const flagged = await salaryEntryIds(all.map((e) => e.id));
    const expected = all.filter((e) => e.source === "SALARY" || e.source === "SALARY_PAYMENT" || (e.source === "REVERSAL" && (e.reversalOf?.source === "SALARY" || e.reversalOf?.source === "SALARY_PAYMENT")));
    expect(new Set(expected.map((e) => e.id))).toEqual(flagged);
    // Coverage: three sheets, the sheet reversal, four payments, the payment reversal.
    expect(flagged.size).toBe(9);
    expect(all.some((e) => e.source === "EXPENSE" && !flagged.has(e.id))).toBe(true);
    const direct = await prisma.$queryRaw<{ id: string; s: boolean }[]>`SELECT "id", dms_is_salary_entry("id") AS s FROM "journal_entries"`;
    for (const r of direct) expect(flagged.has(r.id)).toBe(r.s);
  });

  it("aggregateSalaryRows keeps non-salary rows, groups salary per date and recomputes running balances", () => {
    const row = (id: string, date: string, debit: string, credit: string): LedgerRow & { balance: string } =>
      ({ id, date: new Date(`${date}T00:00:00Z`), entryNo: id, source: "X", sourceId: id, narration: id, memo: null, party: null, debit, credit, balance: "0" });
    const out = aggregateSalaryRows([row("s1", "2026-11-05", "0", "10"), row("n1", "2026-11-05", "5", "0"), row("s2", "2026-11-05", "0", "20.50")], (r) => r.id.startsWith("s"), "100", 1) as (LedgerRow & { balance: string })[];
    expect(out.map((r) => [r.narration, r.debit, r.credit, r.balance])).toEqual([[SALARY_RESTRICTED, "0.00", "30.50", "69.50"], ["n1", "5", "0", "74.50"]]);
  });
});

describe("T2 / T3 ledgers: masked without salary:VIEW, unchanged with it", () => {
  const cases = [
    { name: "cashbook of the cash account", report: "cashbook" as const, q: () => `moneyAccountId=${F.cash.id}&from=2026-09-01&to=2026-12-31` },
    { name: "General Ledger 6100", report: "general-ledger" as const, q: () => `accountId=${F.acc.salaries}&from=2026-09-01&to=2026-12-31` },
    { name: "General Ledger 2410", report: "general-ledger" as const, q: () => `accountId=${F.acc.payable}&from=2026-09-01&to=2026-12-31` },
    { name: "General Ledger of the cash account", report: "general-ledger" as const, q: () => `accountId=${F.cash.coaId}&from=2026-09-01&to=2026-12-31` },
  ];
  for (const c of cases) {
    it(`${c.name}: Manager and a custom accounting role get one restricted row per date with the exact sums (JSON and CSV)`, async () => {
      const full = await gl(F.accountant, c.report, c.q());
      const salaryIds = await salaryEntryIds((await prisma.journalEntry.findMany({ where: { entryNo: { in: full.rows.map((r) => r.entryNo) } }, select: { id: true } })).map((x) => x.id));
      const salaryNos = new Set((await prisma.journalEntry.findMany({ where: { id: { in: [...salaryIds] } }, select: { entryNo: true } })).map((x) => x.entryNo));
      expect(salaryNos.size).toBeGreaterThan(0);
      for (const who of [F.manager, F.ledger]) {
        const m = await gl(who, c.report, c.q());
        noSecrets(JSON.stringify(m));
        expect([m.opening, m.closing, m.totalDebit, m.totalCredit]).toEqual([full.opening, full.closing, full.totalDebit, full.totalCredit]);
        expect(m.rows.at(-1)?.balance).toBe(full.rows.at(-1)?.balance);
        // Non-salary rows unchanged, in order.
        const plain = (rows: Ledger["rows"]) => rows.filter((r) => !salaryNos.has(r.entryNo) && !r.restricted).map((r) => [r.entryNo, r.narration, r.debit, r.credit]);
        expect(plain(m.rows)).toEqual(plain(full.rows));
        // Each restricted row = the unmasked salary sums of its date; one per date.
        const restricted = m.rows.filter((r) => r.restricted);
        expect(new Set(restricted.map((r) => r.date)).size).toBe(restricted.length);
        for (const r of restricted) {
          expect(r).toMatchObject({ narration: SALARY_RESTRICTED, entryNo: "", sourceId: null, memo: null, party: null });
          const same = full.rows.filter((x) => salaryNos.has(x.entryNo) && x.date === r.date);
          expect(Number(r.debit)).toBeCloseTo(same.reduce((a, x) => a + Number(x.debit), 0), 2);
          expect(Number(r.credit)).toBeCloseTo(same.reduce((a, x) => a + Number(x.credit), 0), 2);
        }
        expect(restricted.length).toBe(new Set(full.rows.filter((x) => salaryNos.has(x.entryNo)).map((x) => x.date)).size);
        const text = await csv(who, c.report, c.q());
        noSecrets(text);
        expect(text).toContain(SALARY_RESTRICTED);
      }
      // T3: salary viewers see every salary row as posted.
      expect(full.rows.some((r) => r.narration.startsWith("Salary sheet ") || r.narration.startsWith("Salary payment "))).toBe(true);
      expect(full.rows.some((r) => r.narration === SALARY_RESTRICTED)).toBe(false);
      const admin = await gl(F.admin, c.report, c.q());
      expect(admin.rows.map((r) => r.entryNo)).toEqual(full.rows.map((r) => r.entryNo));
    });
  }

  it("T3: an Accountant's ledger equals the unmasked Phase 4 query; the CSV keeps document numbers", async () => {
    const direct = await generalLedger(F.acc.salaries, "2026-09-01", "2026-12-31");
    const viaRun = await runReport("general-ledger", { accountId: F.acc.salaries, from: "2026-09-01", to: "2026-12-31" }, F.accountant.auth);
    expect(viaRun).toEqual(direct);
    const text = await csv(F.accountant, "general-ledger", `accountId=${F.acc.salaries}&from=2026-09-01&to=2026-12-31`);
    expect(text).toContain(F.sheets.oct.sheetNo);
  });

  it("the 6100 non-payroll expense line stays visible to the Manager", async () => {
    const m = await gl(F.manager, "general-ledger", `accountId=${F.acc.salaries}&from=2026-11-01&to=2026-11-30`);
    expect(m.rows.find((r) => r.source === "EXPENSE")).toMatchObject({ debit: "1000.00" });
  });
});

describe("T4 Sales Manager", () => {
  it("General Ledger and Cashbook stay refused; statement totals equal the salary-view figures", async () => {
    for (const report of ["general-ledger", "cashbook"] as const) {
      const r = await call(reportGet, `/api/v1/accounting/reports/${report}?accountId=${F.acc.salaries}&moneyAccountId=${F.cash.id}`, F.salesManager, { params: { report } });
      expect(r.status).toBe(403);
    }
    for (const [report, q] of [["trial-balance", "asOf=2026-12-31"], ["profit-loss", "from=2026-07-01&to=2026-12-31"], ["balance-sheet", "asOf=2026-12-31"], ["cash-position", "asOf=2026-12-31"], ["cash-flow", "from=2026-07-01&to=2026-12-31"]] as const) {
      const a = await call(reportGet, `/api/v1/accounting/reports/${report}?${q}`, F.salesManager, { params: { report } });
      const b = await call(reportGet, `/api/v1/accounting/reports/${report}?${q}`, F.accountant, { params: { report } });
      expect(a.status, report).toBe(200);
      expect(a.json.data).toEqual(b.json.data);
      noSecrets(JSON.stringify(a.json.data));
    }
  });

  it("OD-11: salary payments are operating cash flow \"Salaries paid\", net of the payment reversal", async () => {
    const cf = await cashFlow("2026-11-01", "2026-12-31");
    expect(cf.reconciles).toBe(true);
    // 31,500 + 5,000 + 7,000 − 7,000 (reversal) + 20,000 = 56,500 out.
    expect(cf.operating.items).toContainEqual({ label: "Salaries paid", amount: "-56500.00" });
    expect(JSON.stringify(cf.unclassified)).not.toMatch(/2410/);
  });
});

describe("T5 dashboard", () => {
  it("as Manager salary entries are collapsed per date and kind with no entry numbers; Admin sees them", async () => {
    const m = await getDashboard(F.manager.auth, "2026-12-15");
    const rows = m.recentTransactions!;
    expect(rows.length).toBeGreaterThan(0);
    noSecrets(JSON.stringify(rows));
    const restricted = rows.filter((r) => r.narration === SALARY_RESTRICTED);
    expect(restricted.length).toBeGreaterThan(0);
    for (const r of restricted) expect(r.entryNo).toBe("—");
    const dec01 = restricted.find((r) => r.date === "2026-12-01" && r.source === "SALARY_PAYMENT");
    expect(dec01?.amount).toBe("20000.00");
    const a = await getDashboard(F.admin.auth, "2026-12-15");
    expect(a.recentTransactions!.some((r) => r.narration === SALARY_RESTRICTED)).toBe(false);
    expect(a.recentTransactions!.some((r) => r.source === "SALARY_PAYMENT" && r.entryNo !== "—")).toBe(true);
  });
});

describe("T6 audit-logs viewer (OD-13)", () => {
  it("as Manager every salary entry keeps time / user / action / entity only; others unchanged; Admin unmasked", async () => {
    // A salary report export, so a SalaryReport entry exists.
    expect((await call(salaryReportGet, "/api/v1/salary/reports/payable?format=csv", F.admin, { params: { report: "payable" } })).status).toBe(200);
    const r = await call(auditGet, "/api/v1/audit-logs?pageSize=200", F.manager);
    expect(r.status).toBe(200);
    const rows = (r.json.data as { rows: unknown[] }).rows as { entity: string; entityId: string | null; action: string; before: unknown; after: unknown; userId: string | null; createdAt: string }[];
    const salaryJournals = await salaryEntryIds((await prisma.journalEntry.findMany({ select: { id: true } })).map((x) => x.id));
    const raw = await prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 200 });
    expect(rows.length).toBe(raw.length);
    const kinds = new Set<string>();
    rows.forEach((row, i) => {
      const o = raw[i];
      expect([row.action, row.entity, row.userId]).toEqual([o.action, o.entity, o.userId]);
      const salary = ["SalarySheet", "SalarySheetReversal", "SalaryStructure", "SalaryPayment", "SalaryReport"].includes(o.entity) || (o.entity === "JournalEntry" && !!o.entityId && salaryJournals.has(o.entityId));
      if (salary) {
        kinds.add(`${o.entity}:${o.action}`);
        expect(row.entityId).toBe(SALARY_RESTRICTED);
        if (o.after != null) expect(row.after).toBe(SALARY_RESTRICTED);
        if (o.before != null) expect(row.before).toBe(SALARY_RESTRICTED);
      } else {
        expect(row.entityId).toBe(o.entityId);
        expect(row.after).toEqual(o.after);
      }
    });
    for (const k of ["SalarySheet:APPROVE", "SalarySheet:REVERSE", "SalaryStructure:CREATE", "SalaryPayment:PAY", "SalaryPayment:REVERSE", "JournalEntry:REVERSE", "SalaryReport:EXPORT"]) expect(kinds.has(k), `${k} in ${[...kinds].join(", ")}`).toBe(true);
    noSecrets(JSON.stringify(rows.filter((x) => x.entityId === SALARY_RESTRICTED)));
    const admin = await listAuditLogs(F.admin.auth, { page: 1, pageSize: 200, dir: "desc" });
    expect(admin.rows.some((x) => x.entityId === SALARY_RESTRICTED)).toBe(false);
    expect(admin.rows.some((x) => x.entity === "SalarySheet" && x.entityId === F.sheets.oct.id)).toBe(true);
  });
});

describe("T7 accepted residual risk Q4", () => {
  it("accepted residual risk Q4: one salary payment on a date gives one aggregated row equal to it, with no identity or document data", async () => {
    const m = await gl(F.manager, "cashbook", `moneyAccountId=${F.cash.id}&from=2026-12-01&to=2026-12-01`);
    const r = m.rows.filter((x) => x.restricted);
    expect(r).toHaveLength(1);
    expect(r[0].date.slice(0, 10)).toBe("2026-12-01");
    expect(r[0]).toMatchObject({ credit: "20000.00", debit: "0.00", narration: SALARY_RESTRICTED, entryNo: "", sourceId: null });
    noSecrets(JSON.stringify(m));
  });

  it("several payments on one date show only their total; a payment and its reversal on one date show both sides", async () => {
    const m = await gl(F.manager, "cashbook", `moneyAccountId=${F.cash.id}&from=2026-11-01&to=2026-11-30`);
    const r = m.rows.filter((x) => x.restricted);
    expect(r.find((x) => x.date.startsWith("2026-11-05"))).toMatchObject({ credit: "36500.00", debit: "0.00" });
    expect(r.find((x) => x.date.startsWith("2026-11-20"))).toMatchObject({ credit: "7000.00", debit: "7000.00" });
    expect(r).toHaveLength(2);
  });
});

describe("R9 no generic journal page or API", () => {
  it("the only route naming a journal is the opening-balance reversal, which refuses a salary journal as not found", async () => {
    const root = path.resolve(import.meta.dirname, "../../src/app");
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
    const routes = walk(root).filter((f) => /(^|\/)(page|route)\.tsx?$/.test(f) && /journal/i.test(path.relative(root, f)));
    expect(routes.map((f) => path.relative(root, f))).toEqual([path.join("api", "v1", "opening-balances", "[journalId]", "reverse", "route.ts")]);
    const r = await call(openingReversePost, `/api/v1/opening-balances/${F.sheets.oct.journalEntryId}/reverse`, F.admin, { method: "POST", body: { reason: "probe" }, params: { journalId: F.sheets.oct.journalEntryId! }, idempotencyKey: "idem-6e-r9" });
    expect(r.status).toBe(404);
  });
});
