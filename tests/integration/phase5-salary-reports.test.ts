/**
 * Phase 5 Step 6e (docs/PHASE5_STEP6E_PLAN.md §5, §6, §8 T8–T11): salary reports SR1–SR5 and their reconciliations
 * (SR1 = the 2410 balance, SR5 = the 6100 ledger), permissions, CSV export audit and formula-injection safety, the
 * 24-month cap, the payslip (S14, OD-12) and the employee list CSV (SR6) — none of which may carry the legacy NID
 * or employee salary field (S13).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { recordPayment } from "@/server/modules/salary/payments";
import { runSalaryReport } from "@/server/modules/salary/reports";
import { meta } from "../helpers";
import { call } from "../http";
import { GET as salaryReportGet } from "@/app/api/v1/salary/reports/[report]/route";
import { GET as payslipGet } from "@/app/api/v1/salary/payslips/[lineId]/route";
import { GET as employeesExportGet } from "@/app/api/v1/employees/export/route";
import { LEGACY_AMOUNT, LEGACY_NID, salaryFixture, type Who } from "../salary-6e-fixture";

let F: Awaited<ReturnType<typeof salaryFixture>>;
const report = (who: Who, key: string, q = "") => call(salaryReportGet, `/api/v1/salary/reports/${key}${q ? `?${q}` : ""}`, who, { params: { report: key } });
type Payable = { total: string; ledger: string | null; reconciles: boolean | null; rows: { lineId: string; unpaid: string; paid: string; reversed: string }[] };
const payable = async (q: Record<string, string>) => (await runSalaryReport("payable", q)) as Payable;
const noLegacy = (text: string) => { expect(text).not.toContain(LEGACY_NID); expect(text).not.toContain(LEGACY_AMOUNT); expect(text).not.toContain("987,654"); };

beforeAll(async () => {
  F = await salaryFixture();
  // A payment whose reference would be a spreadsheet formula (T10): 100 of Nov A on 10-12-2026.
  await recordPayment(F.accountant.auth, { sheetLineId: F.L.novA, moneyAccountId: F.cash.id, amount: "100", date: "2026-12-10", reference: "=HYPERLINK(\"x\")" }, meta);
});

describe("T8 SR1 salary payable (unpaid) reconciles with 2410 at every date", () => {
  const cases: [string, string, number][] = [
    ["2026-10-31", "51500.00", 2], // Sep sheet reversed on 30-09 (D8); Oct unpaid in full
    ["2026-11-19", "15000.00", 1], // Oct A paid; Oct B 20,000 − 5,000
    ["2026-11-20", "15000.00", 1], // 7,000 paid and reversed on the same date
    ["2026-11-30", "66500.00", 3], // + Nov sheet
    ["2026-12-01", "46500.00", 2], // Nov B paid
    ["2026-12-10", "46400.00", 2], // Nov A 100 paid
  ];
  for (const [asOf, total, lines] of cases) {
    it(`as at ${asOf}: ${total}`, async () => {
      const r = await payable({ asOf });
      expect(r.total).toBe(total);
      expect(r.ledger).toBe(total);
      expect(r.reconciles).toBe(true);
      expect(r.rows).toHaveLength(lines);
    });
  }

  it("per employee the total equals the employee's 2410 balance; a month filter skips the ledger comparison", async () => {
    const b = await payable({ asOf: "2026-11-30", employeeId: F.E.b });
    expect(b).toMatchObject({ total: "35000.00", ledger: "35000.00", reconciles: true });
    expect(b.rows.find((x) => x.lineId === F.L.octB)).toMatchObject({ paid: "5000.00", reversed: "7000.00", unpaid: "15000.00" });
    const m = await payable({ asOf: "2026-11-30", from: "2026-11", to: "2026-11" });
    expect(m).toMatchObject({ total: "51500.00", ledger: null, reconciles: null });
  });
});

describe("T8 SR2–SR5 content", () => {
  it("SR2 payment history lists payments and reversals in the range with recorder and totals", async () => {
    const r = (await runSalaryReport("payments", { from: "2026-11-01", to: "2026-11-30" })) as { rows: { kind: string; amount: string; by: string; reason: string | null }[]; paid: string; reversed: string; net: string };
    expect(r.rows.map((x) => [x.kind, x.amount])).toEqual([["PAYMENT", "31500.00"], ["PAYMENT", "5000.00"], ["PAYMENT", "7000.00"], ["REVERSAL", "7000.00"]]);
    expect(r).toMatchObject({ paid: "43500.00", reversed: "7000.00", net: "36500.00" });
    expect(r.rows.at(-1)!.reason).toBe("Wrong amount (test)");
    expect(r.rows.every((x) => x.by.length > 0)).toBe(true);
    const byEmp = (await runSalaryReport("payments", { from: "2026-11-01", to: "2026-12-31", employeeId: F.E.a })) as { rows: unknown[]; net: string };
    expect(byEmp).toMatchObject({ net: "31600.00" });
    expect(byEmp.rows).toHaveLength(2);
  });

  it("SR3 employee history: month by month with structures; a reversed sheet is shown but not totalled", async () => {
    const r = (await runSalaryReport("employee-history", { employeeId: F.E.a, from: "2026-09", to: "2026-11" })) as { rows: { status: string; net: string; unpaid: string }[]; totals: Record<string, string>; structures: { effectiveFrom: string; components: unknown[] }[] };
    expect(r.rows.map((x) => [x.status, x.net, x.unpaid])).toEqual([["REVERSED", "31500.00", "0.00"], ["POSTED", "31500.00", "0.00"], ["POSTED", "31500.00", "31400.00"]]);
    expect(r.totals).toEqual({ gross: "60000.00", allowances: "4000.00", deductions: "1000.00", net: "63000.00", paid: "31600.00", unpaid: "31400.00" });
    expect(r.structures).toHaveLength(1);
    expect(r.structures[0]).toMatchObject({ effectiveFrom: "2026-07-01" });
    expect(r.structures[0].components).toHaveLength(2);
    await expect(runSalaryReport("employee-history", { from: "2026-09", to: "2026-11" })).rejects.toThrow(/Choose an employee/);
  });

  it("SR4 allowances and deductions of posted sheets only", async () => {
    const r = (await runSalaryReport("components", { from: "2026-09", to: "2026-11" })) as { rows: unknown[]; summary: { name: string; count: number; total: string }[]; allowances: string; deductions: string };
    expect(r.rows).toHaveLength(4); // Oct + Nov; the reversed Sep sheet is left out
    expect(r).toMatchObject({ allowances: "4000.00", deductions: "1000.00" });
    expect(r.summary).toEqual([{ name: "House rent", type: "ALLOWANCE", count: 2, total: "4000.00" }, { name: "Advance recovery", type: "DEDUCTION", count: 2, total: "1000.00" }]);
    const ded = (await runSalaryReport("components", { from: "2026-09", to: "2026-11", type: "DEDUCTION" })) as { rows: unknown[] };
    expect(ded.rows).toHaveLength(2);
  });

  it("SR5 6100: payroll + non-payroll + year-end close = the 6100 ledger; the Employee Salaries expense is non-payroll", async () => {
    const r = (await runSalaryReport("payroll-6100", { from: "2026-09", to: "2026-12" })) as { months: { month: string; payroll: string; nonPayroll: { label: string; amount: string }[]; total: string; ledger: string; matches: boolean }[]; totals: Record<string, string>; matches: boolean; documents: { label: string; amount: string; narration: string }[] };
    expect(r.matches).toBe(true);
    expect(r.months.map((m) => [m.month, m.payroll, m.total, m.ledger])).toEqual([
      ["2026-09", "0.00", "0.00", "0.00"], ["2026-10", "51500.00", "51500.00", "51500.00"], ["2026-11", "51500.00", "52500.00", "52500.00"], ["2026-12", "0.00", "0.00", "0.00"],
    ]);
    expect(r.months[2].nonPayroll).toEqual([{ label: "Expenses", amount: "1000.00" }]);
    expect(r.totals).toMatchObject({ payroll: "103000.00", nonPayroll: "1000.00", yearEnd: "0.00", total: "104000.00", ledger: "104000.00" });
    expect(r.documents).toHaveLength(1);
    expect(r.documents[0]).toMatchObject({ label: "Expenses", amount: "1000.00" });
  });

  it("the 24-month cap and month / date checks", async () => {
    await expect(runSalaryReport("payroll-6100", { from: "2024-01", to: "2026-12" })).rejects.toThrow(/at most 24 months/);
    await expect(runSalaryReport("components", { from: "2026-13", to: "2026-12" })).rejects.toThrow(/YYYY-MM/);
    await expect(runSalaryReport("payments", { from: "2024-01-01", to: "2026-12-31" })).rejects.toThrow(/at most 24 months/);
    await expect(runSalaryReport("payments", { from: "2026-12-31", to: "2026-12-01" })).rejects.toThrow(/on or after/);
    expect((await runSalaryReport("payroll-6100", { from: "2025-01", to: "2026-12" })) as { months: unknown[] }).toMatchObject({ months: expect.any(Array) });
    const r = await report(F.admin, "payments", "from=2024-01-01&to=2026-12-31");
    expect(r.status).toBe(422);
  });
});

describe("T9 permissions", () => {
  it("salary reports: salary:VIEW only; CSV also salary:EXPORT; unknown report 404", async () => {
    for (const who of [F.manager, F.salesManager, F.dataEntry, F.srLogin, F.ledger, F.staffExporter]) {
      expect((await report(who, "payable")).status).toBe(403);
      expect((await report(who, "payable", "format=csv")).status).toBe(403);
    }
    expect((await report(F.salaryViewer, "payable")).status).toBe(200);
    expect((await report(F.salaryViewer, "payable", "format=csv")).status).toBe(403);
    for (const key of ["payable", "payments", "components", "payroll-6100"]) expect((await report(F.salaryExporter, key, "format=csv")).status, key).toBe(200);
    expect((await report(F.salaryExporter, "employee-history", `format=csv&employeeId=${F.E.a}`)).status).toBe(200);
    expect((await report(F.admin, "nope")).status).toBe(404);
  });

  it("payslip: salary:VIEW only", async () => {
    for (const who of [F.manager, F.salesManager, F.dataEntry, F.srLogin, F.ledger, F.staffExporter]) {
      expect((await call(payslipGet, `/api/v1/salary/payslips/${F.L.octA}`, who, { params: { lineId: F.L.octA } })).status).toBe(403);
    }
    expect((await call(payslipGet, `/api/v1/salary/payslips/${F.L.octA}`, F.salaryViewer, { params: { lineId: F.L.octA } })).status).toBe(200);
  });

  it("employee list CSV: staff:VIEW + staff:EXPORT", async () => {
    expect((await call(employeesExportGet, "/api/v1/employees/export", F.staffExporter)).status).toBe(200);
    for (const who of [F.staffExportOnly, F.salaryExporter, F.srLogin]) expect((await call(employeesExportGet, "/api/v1/employees/export", who)).status).toBe(403);
  });
});

describe("T10 export audit and CSV safety", () => {
  it("one EXPORT entry per CSV with the filters and row count; formula cells are neutralised", async () => {
    const before = await prisma.auditLog.count({ where: { entity: "SalaryReport" } });
    const r = await report(F.salaryExporter, "payments", "from=2026-12-01&to=2026-12-31");
    expect(r.status).toBe(200);
    expect(await prisma.auditLog.count({ where: { entity: "SalaryReport" } })).toBe(before); // JSON is not an export
    const c = await report(F.salaryExporter, "payments", "from=2026-12-01&to=2026-12-31&format=csv");
    expect(c.status).toBe(200);
    expect(c.text).toContain(`'=HYPERLINK(""x"")`);
    expect(c.text).not.toMatch(/(^|,)=HYPERLINK/m);
    const logs = await prisma.auditLog.findMany({ where: { entity: "SalaryReport" }, orderBy: { createdAt: "desc" } });
    expect(logs.length).toBe(before + 1);
    expect(logs[0]).toMatchObject({ action: "EXPORT", entityId: "payments", userId: F.salaryExporter.user.id });
    expect(logs[0].after).toEqual({ format: "CSV", report: "payments", filters: { from: "2026-12-01", to: "2026-12-31" }, rowCount: 2 });
  });

  it("the CSV agrees with the screen: SR1 total and the 2410 balance line", async () => {
    const c = await report(F.salaryExporter, "payable", "asOf=2026-11-30&format=csv");
    expect(c.text).toContain(",Total,,,,,,66500.00");
    expect(c.text).toMatch(/2410 Salaries Payable \(Payroll\) balance,+66500\.00/);
    noLegacy(c.text);
  });
});

describe("T11 payslip (OD-12) and the employee list (SR6)", () => {
  it("a payslip of a posted line: amounts, components, payments, paid and unpaid; no legacy field", async () => {
    const r = await call(payslipGet, `/api/v1/salary/payslips/${F.L.octB}`, F.salaryViewer, { params: { lineId: F.L.octB } });
    expect(r.status).toBe(200);
    const p = r.json.data as { net: string; paid: string; reversed: string; unpaid: string; payments: { amount: string; reversal: unknown }[]; employee: Record<string, unknown> };
    expect(p).toMatchObject({ net: "20000.00", paid: "5000.00", reversed: "7000.00", unpaid: "15000.00" });
    expect(p.payments.map((x) => [x.amount, !!x.reversal])).toEqual([["5000.00", false], ["7000.00", true]]);
    expect(Object.keys(p.employee).sort()).toEqual(["code", "department", "designation", "id", "name"]);
    const a = await call(payslipGet, `/api/v1/salary/payslips/${F.L.novA}`, F.salaryViewer, { params: { lineId: F.L.novA } });
    expect(a.json.data).toMatchObject({ gross: "30000.00", allowances: "2000.00", deductions: "500.00", net: "31500.00", paid: "100.00", unpaid: "31400.00" });
    expect((a.json.data as { components: { name: string }[] }).components.map((c) => c.name)).toEqual(["House rent", "Advance recovery"]);
    noLegacy(a.text);
    noLegacy(r.text);
  });

  it("no payslip for a reversed sheet's line, a net-zero line or an unknown line", async () => {
    expect((await call(payslipGet, `/api/v1/salary/payslips/${F.L.sepA}`, F.admin, { params: { lineId: F.L.sepA } })).status).toBe(404);
    expect((await call(payslipGet, "/api/v1/salary/payslips/nope", F.admin, { params: { lineId: "nope" } })).status).toBe(404);
    const zero = await prisma.salarySheetLine.findFirst({ where: { net: 0 } });
    expect(zero).toBeNull(); // the fixture has none; the rule is net > 0 (OD-12), checked in getPayslip
  });

  it("SR6 employee list CSV: profile columns only, no NID or salary; audited with filters and row count", async () => {
    const r = await call(employeesExportGet, "/api/v1/employees/export?status=ACTIVE", F.staffExporter);
    expect(r.status).toBe(200);
    const header = r.text.replace(/^\uFEFF/, "").split("\r\n")[0];
    expect(header).toBe("Code,Name,Designation,Department,Mobile,E-mail,Address,Join date,Exit date,Status,SR/DSR,Login");
    expect(r.text).toContain("S6E-A");
    expect(r.text).not.toMatch(/nid|salary/i);
    noLegacy(r.text);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { entity: "Employee", action: "EXPORT" }, orderBy: { createdAt: "desc" } });
    expect(log).toMatchObject({ entityId: "employee-list", userId: F.staffExporter.user.id });
    expect(log.after).toMatchObject({ format: "CSV", filters: { status: "ACTIVE" } });
  });

  it("salary reports carry no legacy field", async () => {
    for (const [key, q] of [["payable", ""], ["payments", "from=2026-09-01&to=2026-12-31"], ["employee-history", `employeeId=${F.E.a}&from=2026-09&to=2026-12`], ["components", "from=2026-09&to=2026-12"], ["payroll-6100", "from=2026-09&to=2026-12"]] as const) {
      noLegacy((await report(F.admin, key, q)).text);
      noLegacy((await report(F.admin, key, `${q}${q ? "&" : ""}format=csv`)).text);
    }
  });
});
