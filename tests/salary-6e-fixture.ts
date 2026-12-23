/**
 * Phase 5 Step 6e test fixture (docs/PHASE5_STEP6E_PLAN.md §8): a fresh test database with three posted salary
 * sheets (Sep 2026 reversed, Oct and Nov 2026 posted), payments, one payment reversal and one "Employee Salaries"
 * expense (non-payroll 6100), plus the users the masking and report tests sign in as. Test database only.
 *
 * Dates (D8 reversals keep the original date while the period is open):
 *  - 2026-09-30  Sep sheet posted and reversed (no payments)
 *  - 2026-10-31  Oct sheet posted: A 31,500 (30,000 + 2,000 − 500), B 20,000
 *  - 2026-11-05  Oct A paid 31,500; Oct B paid 5,000 (two payments from cash on one date)
 *  - 2026-11-10  Expense "Employee Salaries" 1,000 from cash (non-payroll 6100)
 *  - 2026-11-20  Oct B paid 7,000 and that payment reversed (same date)
 *  - 2026-11-30  Nov sheet posted: A 31,500, B 20,000
 *  - 2026-12-01  Nov B paid 20,000 (the only salary payment from cash on that date: Q4)
 */
import { prisma } from "@/server/db";
import { ownerTx } from "./owner-db";
import { createStructure } from "@/server/modules/salary/structures";
import { generateSheet, submitSheet } from "@/server/modules/salary/sheets";
import { reverseSheet } from "@/server/modules/salary/reversals";
import { recordPayment } from "@/server/modules/salary/payments";
import { reversePayment } from "@/server/modules/salary/payment-reversals";
import { recordExpenseIncome } from "@/server/modules/accounting/expenses";
import { decide } from "@/server/modules/approvals/decide";
import { freshDb, fundAccount, meta, superAdmin, userWithCustomRole, userWithRole } from "./helpers";

export type Who = Awaited<ReturnType<typeof userWithRole>>;
/** Synthetic legacy values on employee A (S13): no payslip, report or CSV may contain them. */
export const LEGACY_NID = "LEGACY-NID-6E-0001";
export const LEGACY_AMOUNT = "987654.32";
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

export async function salaryFixture() {
  await freshDb();
  const admin = await superAdmin();
  const maker = await userWithCustomRole("P6E_MAKER", [["salary", "VIEW"], ["salary", "CREATE"]]);
  const accountant = await userWithRole("ACCOUNTANT");
  const adminC = await userWithRole("ADMIN");
  const manager = await userWithRole("MANAGER");
  const salesManager = await userWithRole("SALES_MANAGER");
  const dataEntry = await userWithRole("DATA_ENTRY_OPERATOR");
  const srLogin = await userWithRole("SALES_REPRESENTATIVE");
  /** accounting:VIEW + reports, no salary (T2's custom role). */
  const ledger = await userWithCustomRole("P6E_LEDGER", [["accounting", "VIEW"], ["reports", "VIEW"], ["reports", "EXPORT"], ["audit", "VIEW"], ["dashboard", "VIEW"]]);
  const salaryViewer = await userWithCustomRole("P6E_SALARY_VIEW", [["salary", "VIEW"]]);
  const salaryExporter = await userWithCustomRole("P6E_SALARY_EXPORT", [["salary", "VIEW"], ["salary", "EXPORT"]]);
  const staffExporter = await userWithCustomRole("P6E_STAFF_EXPORT", [["staff", "VIEW"], ["staff", "EXPORT"]]);
  const staffExportOnly = await userWithCustomRole("P6E_STAFF_EXPORT_ONLY", [["staff", "EXPORT"]]);
  await prisma.systemSetting.upsert({ where: { key: "posting.journalApprovalThreshold" }, update: { value: "100000" }, create: { key: "posting.journalApprovalThreshold", value: "100000", group: "BUSINESS" } });

  const c = await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } });
  const cash = { id: c.id, coaId: c.coaId };
  await fundAccount(cash.id, "5000000", "2026-07-01");
  const coa = async (key: string) => (await prisma.chartOfAccount.findFirstOrThrow({ where: { systemKey: key } })).id;
  const acc = { salaries: await coa("SALARIES_EXPENSE"), payable: await coa("PAYROLL_PAYABLE") };

  const emp = async (code: string, more: Record<string, unknown> = {}) =>
    (await prisma.employee.create({ data: { code, name: `Test Employee ${code}`, joinDate: d("2024-01-01"), status: "ACTIVE", designation: "Officer", department: "Sales", ...more }, select: { id: true } })).id;
  // A legacy NID value on A (test data, never read by the application, S13): a payslip or CSV must not contain it.
  const E = { a: await emp("S6E-A"), b: await emp("S6E-B") };
  // The guard refuses new legacy values, so it is switched off for this one statement (test database only).
  await ownerTx(async (tx) => {
    await tx.$executeRawUnsafe(`ALTER TABLE "employees" DISABLE TRIGGER "employees_guard"`);
    await tx.$executeRaw`UPDATE "employees" SET "nid" = ${LEGACY_NID}, "salary" = ${LEGACY_AMOUNT}::numeric WHERE "id" = ${E.a}`;
    await tx.$executeRawUnsafe(`ALTER TABLE "employees" ENABLE TRIGGER "employees_guard"`);
  });
  await createStructure(maker.auth, { employeeId: E.a, effectiveFrom: "2026-07-01", gross: "30000", components: [{ name: "House rent", type: "ALLOWANCE", amount: "2000" }, { name: "Advance recovery", type: "DEDUCTION", amount: "500" }] }, meta);
  await createStructure(maker.auth, { employeeId: E.b, effectiveFrom: "2026-07-01", gross: "20000" }, meta);

  const posted = async (month: string) => {
    const g = await generateSheet(maker.auth, { month }, meta);
    const s = await submitSheet(maker.auth, g.id, meta);
    await decide(accountant.auth, s.approvalId, "APPROVED", null, meta);
    return (await prisma.salarySheet.findUniqueOrThrow({ where: { id: g.id }, select: { id: true, sheetNo: true, journalEntryId: true } }));
  };
  const lineOf = async (sheetId: string, employeeId: string) => (await prisma.salarySheetLine.findUniqueOrThrow({ where: { sheetId_employeeId: { sheetId, employeeId } } })).id;
  const pay = async (lineId: string, amount: string, date: string, reference?: string) =>
    (await recordPayment(accountant.auth, { sheetLineId: lineId, moneyAccountId: cash.id, amount, date, reference }, meta)) as { id: string; paymentNo: string };

  const sep = await posted("2026-09");
  await reverseSheet(adminC.auth, sep.id, { reason: "Generated by mistake (test)" }, meta);
  const oct = await posted("2026-10");
  const nov = await posted("2026-11");
  const L = { octA: await lineOf(oct.id, E.a), octB: await lineOf(oct.id, E.b), novA: await lineOf(nov.id, E.a), novB: await lineOf(nov.id, E.b), sepA: await lineOf(sep.id, E.a) };
  const P = {
    octA: await pay(L.octA, "31500", "2026-11-05", "CHQ-6E-SECRET-REF"),
    octB1: await pay(L.octB, "5000", "2026-11-05"),
    octB2: await pay(L.octB, "7000", "2026-11-20"),
    novB: await pay(L.novB, "20000", "2026-12-01"),
  };
  await reversePayment(adminC.auth, P.octB2.id, { reason: "Wrong amount (test)" }, meta);
  const cat = await prisma.expenseCategory.findFirstOrThrow({ where: { name: "Employee Salaries" } });
  await recordExpenseIncome(accountant.auth, "EXPENSE", { date: "2026-11-10", categoryId: cat.id, moneyAccountId: cash.id, amount: "1000", description: "Casual labour (test)" }, meta);

  return { admin, maker, accountant, adminC, manager, salesManager, dataEntry, srLogin, ledger, salaryViewer, salaryExporter, staffExporter, staffExportOnly, cash, acc, E, L, P, sheets: { sep, oct, nov } };
}
