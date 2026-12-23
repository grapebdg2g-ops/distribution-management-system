/**
 * Phase 5 Step 6a (docs/PHASE5_STEP6_PLAN.md §4, §5, §11, §12, §13): the staff and salary database foundation.
 * There is no salary service before sub-step 6c, so these tests drive the tables the way the services will — in one
 * transaction with the application's write key — and prove that the database refuses every forbidden path:
 * 6100 / 2410 accounts, the employees guard (S13), structures (S4, Q2), sheets (S3, S7, S10b, P4, P7), payments
 * (S5-pay, S6, S10b), payment reversals (S9, S10, P5, Q1, Q3), sheet reversals (S8, P1, P3, O1), salary journals,
 * the canDecide ↔ dms_may_decide parity for the salary types (§4.5.1), the S13 no-read rule and db:verify.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx, type Tx } from "@/server/db";
import { ownerDb, ownerTx } from "../owner-db";
import { canDecide, decideApprovalIn, requestApprovalIn } from "@/server/modules/approvals/service";
import { createRep, getRep, listReps, setRepUser, updateRep } from "@/server/modules/sr/service";
import { postJournal, reverseJournal } from "@/server/posting/journal";
import { NEVER_IN_ACCOUNTING_DOCS, PARTY_REQUIRED, SYSTEM_ACCOUNTS } from "@/server/posting/accounts";
import { DOC_TYPES } from "@/lib/settings-registry";
import { ROLE_CODES } from "@/lib/permissions";
import { dbDateToISO } from "@/lib/dates";
import { runChecks } from "../../scripts/verify-ledgers";
import { runSeed } from "../../prisma/seed/run";
import { ADMIN_PASSWORD, TODAY, freshDb, fundAccount, meta, superAdmin, userWithCustomRole, userWithRole } from "../helpers";
import type { ApprovalType } from "@/generated/prisma/enums";

type Who = Awaited<ReturnType<typeof userWithRole>>;
type Comp = { name: string; type: "ALLOWANCE" | "DEDUCTION"; amount: string; recurring?: boolean };

const SALARY_TYPES: ApprovalType[] = ["SALARY_SHEET", "SALARY_SHEET_REVERSAL", "SALARY_PAYMENT_REVERSAL"];
/** Step 10a: compared at type level too, because its decision also depends on the payment (OD-38). */
const TYPE_LEVEL: ApprovalType[] = [...SALARY_TYPES, "COMMISSION_PAYMENT_REVERSAL"];
const OTHER_TYPES: ApprovalType[] = [
  "BACKDATED_STOCK", "STOCK_ADJUSTMENT", "CREDIT_LIMIT_OVERRIDE", "NEGATIVE_STOCK", "REVERSAL", "JOURNAL_VOUCHER", "PRICE_BELOW_COST",
  "OPENING_BALANCE_IMPORT", "PERIOD_UNLOCK", "YEAR_END_CLOSE", "COMMISSION_STATEMENT", "SR_SHORTAGE_WRITE_OFF", "COMMISSION_OFFSET",
  "SR_DEPOSIT_REVERSAL", "FIELD_COLLECTION_REVERSAL", "SR_WRITE_OFF_REVERSAL", "COMMISSION_OFFSET_REVERSAL",
];

let admin: Who; // Super Admin
let maker1: Who; // salary:CREATE only (custom role)
let maker2: Who;
let maker3: Who;
let accountant: Who; // salary: everything (Accountant)
let adminB: Who; // salary: everything (Admin)
let adminC: Who;
let manager: Who; // no salary rights
let cash: { id: string; coaId: string };
const emp: Record<string, string> = {};

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const lastDay = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const money2 = (n: number) => n.toFixed(2);

/** A transaction in which the database knows the acting user (dms.actor; S7 editors). */
function act<T>(userId: string, fn: (tx: Tx) => Promise<T>) {
  return withTx(async (tx) => {
    await tx.$queryRaw`SELECT set_config('dms.actor', ${userId}, true)`;
    return fn(tx);
  });
}

let ec = 0;
async function makeEmployee(label: string, joinDate: string | null = "2026-01-01") {
  ec += 1;
  const e = await prisma.employee.create({ data: { code: `T6-${ec}`, name: `Test Employee ${label}`, joinDate: joinDate ? d(joinDate) : null }, select: { id: true } });
  emp[label] = e.id;
  return e.id;
}

async function structure(employeeId: string, from: string, gross: string, comps: Comp[] = [], by: Who = maker1) {
  return withTx(async (tx) => {
    const s = await tx.employeeSalaryStructure.create({ data: { employeeId, effectiveFrom: d(from), gross, createdById: by.user.id } });
    for (const c of comps) await tx.employeeSalaryStructureComponent.create({ data: { structureId: s.id, name: c.name, type: c.type, amount: c.amount } });
    return s;
  });
}

let sn = 0;
type LineSpec = { employeeId: string; structureId: string; gross: string; comps?: Comp[] };
async function draft(month: string, lines: LineSpec[], by: Who = maker1) {
  return act(by.user.id, async (tx) => {
    sn += 1;
    const sheet = await tx.salarySheet.create({
      data: { sheetNo: `SAL-T-${sn}`, month: d(month), periodEnd: d(lastDay(month)), createdById: by.user.id, calculatedById: by.user.id },
    });
    for (const l of lines) await addLine(tx, sheet.id, l);
    return sheet;
  });
}

async function addLine(tx: Tx, sheetId: string, l: LineSpec) {
  const comps = l.comps ?? [];
  const a = comps.filter((c) => c.type === "ALLOWANCE").reduce((s, c) => s + Number(c.amount), 0);
  const ded = comps.filter((c) => c.type === "DEDUCTION").reduce((s, c) => s + Number(c.amount), 0);
  const line = await tx.salarySheetLine.create({
    data: { sheetId, employeeId: l.employeeId, structureId: l.structureId, gross: l.gross, allowances: money2(a), deductions: money2(ded), net: money2(Number(l.gross) + a - ded) },
  });
  for (const c of comps) {
    await tx.salarySheetLineComponent.create({ data: { lineId: line.id, name: c.name, type: c.type, amount: c.amount, recurring: c.recurring ?? true } });
  }
  return line;
}

async function submit(sheetId: string, by: Who = maker1) {
  return withTx(async (tx) => {
    const req = await requestApprovalIn(tx, by.auth, { type: "SALARY_SHEET", entity: "SalarySheet", entityId: sheetId, reason: "Salary sheet" }, meta);
    await tx.salarySheet.update({ where: { id: sheetId }, data: { status: "SUBMITTED", submittedById: by.user.id, approvalId: req.id } });
    return req;
  });
}

/** P4: the decision, the journal and POSTED in one transaction. */
async function approveAndPost(sheetId: string, by: Who, opts: { journalDate?: string; skipEmployeeOn?: string } = {}) {
  return withTx(async (tx) => {
    const s = await tx.salarySheet.findUniqueOrThrow({ where: { id: sheetId }, include: { lines: true } });
    await decideApprovalIn(tx, by.auth, s.approvalId!, "APPROVED", undefined, meta);
    const lines = s.lines.filter((l) => Number(l.net) > 0).flatMap((l) => [
      { account: { key: "SALARIES_EXPENSE" as const }, debit: l.net.toString(), employeeId: l.employeeId },
      { account: { key: "PAYROLL_PAYABLE" as const }, credit: l.net.toString(), employeeId: l.employeeId },
    ]);
    const je = await postJournal(tx, {
      date: opts.journalDate ?? dbDateToISO(s.periodEnd), source: "SALARY", sourceId: s.id, narration: `Salary sheet ${s.sheetNo}`,
      userId: by.user.id, approvalRequestId: s.approvalId, lines,
    });
    await tx.salarySheet.update({ where: { id: sheetId }, data: { status: "POSTED", approvedById: by.user.id, journalEntryId: je.id } });
    return je;
  });
}

async function postedSheet(month: string, lines: LineSpec[], approver: Who = accountant) {
  const s = await draft(month, lines);
  await submit(s.id);
  await approveAndPost(s.id, approver);
  return prisma.salarySheet.findUniqueOrThrow({ where: { id: s.id }, include: { lines: true } });
}

let pn = 0;
async function pay(lineId: string, amount: string, by: Who = accountant, date = TODAY) {
  return withTx(async (tx) => {
    const line = await tx.salarySheetLine.findUniqueOrThrow({ where: { id: lineId } });
    pn += 1;
    const id = `sp-t-${pn}-${Date.now()}`;
    const je = await postJournal(tx, {
      date, source: "SALARY_PAYMENT", sourceId: id, narration: "Salary payment", userId: by.user.id,
      lines: [
        { account: { key: "PAYROLL_PAYABLE" }, debit: amount, employeeId: line.employeeId },
        { account: { id: cash.coaId }, credit: amount, employeeId: line.employeeId },
      ],
    });
    return tx.salaryPayment.create({
      data: { id, paymentNo: `SLP-T-${pn}`, date: d(date), sheetLineId: lineId, employeeId: line.employeeId, moneyAccountId: cash.id, amount, createdById: by.user.id, journalEntryId: je.id },
    });
  });
}

let rn = 0;
async function reversePayment(paymentId: string, by: Who, approvalId: string | null = null) {
  return withTx(async (tx) => {
    const p = await tx.salaryPayment.findUniqueOrThrow({ where: { id: paymentId } });
    const je = await reverseJournal(tx, p.journalEntryId, { date: TODAY, reason: "Paid to the wrong account", userId: by.user.id, approvalRequestId: approvalId });
    rn += 1;
    return tx.salaryPaymentReversal.create({
      data: { reversalNo: `SPR-T-${rn}`, paymentId, reason: "Paid to the wrong account", date: d(TODAY), approvalId, createdById: by.user.id, journalEntryId: je.id },
    });
  });
}

async function reverseSheet(sheetId: string, by: Who, approvalId: string | null = null) {
  return withTx(async (tx) => {
    const s = await tx.salarySheet.findUniqueOrThrow({ where: { id: sheetId } });
    const je = await reverseJournal(tx, s.journalEntryId!, { date: TODAY, reason: "Wrong month", userId: by.user.id, approvalRequestId: approvalId });
    rn += 1;
    const r = await tx.salarySheetReversal.create({
      data: { reversalNo: `SAR-T-${rn}`, sheetId, reason: "Wrong month", date: d(TODAY), approvalId, createdById: by.user.id, journalEntryId: je.id },
    });
    await tx.salarySheet.update({ where: { id: sheetId }, data: { status: "REVERSED" } });
    return r;
  });
}

async function requestFor(type: ApprovalType, entity: string, entityId: string, by: Who) {
  return withTx((tx) => requestApprovalIn(tx, by.auth, { type, entity, entityId, reason: "Reversal needed" }, meta));
}

/** Decide a request APPROVED through the application's approval path. */
async function approve(id: string, by: Who) {
  return withTx((tx) => decideApprovalIn(tx, by.auth, id, "APPROVED", undefined, meta));
}

const setThreshold = (v: string) => prisma.systemSetting.upsert({ where: { key: "posting.journalApprovalThreshold" }, update: { value: v }, create: { key: "posting.journalApprovalThreshold", value: v, group: "BUSINESS" } });
const one = async <T,>(sql: string) => (await prisma.$queryRawUnsafe<T[]>(sql))[0];

beforeAll(async () => {
  await freshDb();
  admin = await superAdmin();
  maker1 = await userWithCustomRole("P6_MAKER", [["salary", "VIEW"], ["salary", "CREATE"]]);
  maker2 = await userWithRole("P6_MAKER");
  maker3 = await userWithRole("P6_MAKER");
  accountant = await userWithRole("ACCOUNTANT");
  adminB = await userWithRole("ADMIN");
  adminC = await userWithRole("ADMIN");
  manager = await userWithRole("MANAGER");
  const c = await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } });
  cash = { id: c.id, coaId: c.coaId };
  await fundAccount(cash.id, "5000000");
});

// ---------------------------------------------------------------------------------------------------------------
describe("6100 / 2410 accounts, seed and posting rules (S1 accounts, S12, C5)", () => {
  it("6100 is the system account SALARIES_EXPENSE with code and name unchanged; 2410 PAYROLL_PAYABLE is new; 2400 is untouched", async () => {
    const a6100 = await prisma.chartOfAccount.findUniqueOrThrow({ where: { code: "6100" } });
    expect(a6100).toMatchObject({ name: "Salaries & Wages", type: "EXPENSE", isSystem: true, systemKey: "SALARIES_EXPENSE", isGroup: false, isActive: true });
    const a2410 = await prisma.chartOfAccount.findUniqueOrThrow({ where: { code: "2410" } });
    expect(a2410).toMatchObject({ name: "Salaries Payable (Payroll)", type: "LIABILITY", isSystem: true, systemKey: "PAYROLL_PAYABLE", isGroup: false });
    const a2400 = await prisma.chartOfAccount.findUniqueOrThrow({ where: { code: "2400" } });
    expect(a2400).toMatchObject({ name: "Salaries Payable", systemKey: null, isSystem: false });
    // S12: the "Employee Salaries" expense category still posts to 6100.
    const cat = await prisma.expenseCategory.findUniqueOrThrow({ where: { name: "Employee Salaries" } });
    expect(cat.coaId).toBe(a6100.id);
  });

  it("the seed is idempotent and adds the salary document numbers", async () => {
    const seedOpts = { adminUsername: "superadmin", adminPassword: ADMIN_PASSWORD, adminFullName: "Super Administrator", companyName: "Test Distribution Ltd", fyStartISO: "2026-07-01" };
    await runSeed(prisma, seedOpts);
    await runSeed(prisma, seedOpts);
    expect(await prisma.chartOfAccount.count({ where: { systemKey: { in: ["SALARIES_EXPENSE", "PAYROLL_PAYABLE"] } } })).toBe(2);
    expect([DOC_TYPES.SALARY_SHEET.prefix, DOC_TYPES.SALARY_PAYMENT.prefix, DOC_TYPES.SALARY_SHEET_REVERSAL.prefix, DOC_TYPES.SALARY_PAYMENT_REVERSAL.prefix])
      .toEqual(["SAL", "SLP", "SAR", "SPR"]);
    expect(SYSTEM_ACCOUNTS).toEqual(expect.arrayContaining(["SALARIES_EXPENSE", "PAYROLL_PAYABLE"]));
    expect(PARTY_REQUIRED.PAYROLL_PAYABLE).toBe("employeeId");
    expect(NEVER_IN_ACCOUNTING_DOCS).toContain("PAYROLL_PAYABLE");
  });

  it("the engine refuses 2410 outside salary documents, 2410 without the employee, and a salary line without the employee", async () => {
    const e = await makeEmployee("engine");
    const base = { date: TODAY, sourceId: "x", narration: "t", userId: admin.user.id };
    await expect(withTx((tx) => postJournal(tx, { ...base, source: "OPENING_BALANCE", lines: [
      { account: { key: "OPENING_EQUITY" }, debit: "10" }, { account: { key: "PAYROLL_PAYABLE" }, credit: "10", employeeId: e }] })))
      .rejects.toThrow(/posted only by salary sheets, salary payments and their reversals/);
    await expect(withTx((tx) => postJournal(tx, { ...base, source: "SALARY", lines: [
      { account: { key: "SALARIES_EXPENSE" }, debit: "10", employeeId: e }, { account: { key: "PAYROLL_PAYABLE" }, credit: "10" }] })))
      .rejects.toThrow(/requires an employee/);
    await expect(withTx((tx) => postJournal(tx, { ...base, source: "SALARY", lines: [
      { account: { key: "SALARIES_EXPENSE" }, debit: "10" }, { account: { key: "PAYROLL_PAYABLE" }, credit: "10", employeeId: e }] })))
      .rejects.toThrow(/every line of a salary journal must name the employee/);
    // S12 / C5: 6100 stays open to other postings without an employee.
    await withTx((tx) => postJournal(tx, { ...base, source: "OPENING_BALANCE", sourceId: "s12", lines: [
      { account: { key: "SALARIES_EXPENSE" }, debit: "10" }, { account: { key: "OPENING_EQUITY" }, credit: "10" }] }));
  });

  it("the database refuses, at commit, 2410 lines without the employee or from another source, and a salary journal not recorded by its document (direct SQL)", async () => {
    const e = await makeEmployee("rawjournal");
    const acc = Object.fromEntries((await prisma.chartOfAccount.findMany({ where: { systemKey: { in: ["PAYROLL_PAYABLE", "SALARIES_EXPENSE", "CASH"] } } })).map((a) => [a.systemKey!, a.id]));
    const fy = await prisma.financialYear.findFirstOrThrow({ where: { isCurrent: true } });
    let k = 0;
    const attempt = (source: string, a1: string, emp1: string | null, emp2: string | null, lineRuleFirst = false) => withTx(async (tx) => {
      k += 1;
      // The line rule is a commit check like the document rule; made immediate here to test it on its own.
      if (lineRuleFirst) await tx.$executeRawUnsafe(`SET CONSTRAINTS "jel_salary_lines" IMMEDIATE`);
      const id = `p6-je-${k}-${Date.now()}`;
      await tx.$executeRawUnsafe(`INSERT INTO "journal_entries" ("id","entryNo","date","financialYearId","source","sourceId","narration","totalDebit","totalCredit","createdById")
        VALUES ('${id}','P6-T-${k}-${Date.now()}','2026-12-15','${fy.id}','${source}','nodoc','t',100,100,'${admin.user.id}')`);
      await tx.$executeRawUnsafe(`INSERT INTO "journal_entry_lines" ("id","journalEntryId","lineNo","accountId","debit","credit","employeeId","date")
        VALUES ('${id}-1','${id}',1,'${acc[a1]}',100,0,${emp1 ? `'${emp1}'` : "NULL"},'2026-12-15'),
               ('${id}-2','${id}',2,'${acc.PAYROLL_PAYABLE}',0,100,${emp2 ? `'${emp2}'` : "NULL"},'2026-12-15')`);
    });
    await expect(attempt("OPENING_BALANCE", "CASH", null, e)).rejects.toThrow(/DMS_ACCOUNT_RESTRICTED: Salaries Payable \(Payroll\) is posted only by salary/);
    await expect(attempt("SALE", "CASH", null, e)).rejects.toThrow(/DMS_ACCOUNT_RESTRICTED/);
    await expect(attempt("SALE", "CASH", null, null)).rejects.toThrow(/DMS_ACCOUNT_RESTRICTED: a line on Salaries Payable \(Payroll\) must name the employee/);
    await expect(attempt("SALARY", "SALARIES_EXPENSE", null, e, true)).rejects.toThrow(/every line of a salary journal must name the employee/);
    await expect(attempt("SALARY", "SALARIES_EXPENSE", e, e)).rejects.toThrow(/DMS_REVERSAL_INVALID: a salary journal is recorded only by its salary sheet/);
    await expect(attempt("SALARY_PAYMENT", "CASH", e, e)).rejects.toThrow(/DMS_REVERSAL_INVALID/);
  });

  it("vouchers, expenses and income may not use 2410 (dms_check_accounting_doc_line)", async () => {
    const body = await one<{ src: string }>(`SELECT prosrc AS src FROM pg_proc WHERE proname = 'dms_check_accounting_doc_line'`);
    expect(body.src).toMatch(/'PAYROLL_PAYABLE'/);
    expect(body.src).toMatch(/'INVENTORY', 'SR_RECEIVABLE', 'COMMISSION_PAYABLE', 'RETAINED_EARNINGS', 'COGS', 'ROUNDING'/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("employees guard (S13, never deleted)", () => {
  it("refuses delete, truncate, a code change and any legacy NID / salary value; stamps the time", async () => {
    const e = await makeEmployee("guard");
    await expect(ownerDb.$executeRawUnsafe(`DELETE FROM "employees" WHERE "id" = '${e}'`)).rejects.toThrow(/DMS_EMPLOYEE_IMMUTABLE/);
    await expect(ownerDb.$executeRawUnsafe(`TRUNCATE "employees" CASCADE`)).rejects.toThrow(/DMS_|truncat/i);
    await expect(prisma.$executeRawUnsafe(`UPDATE "employees" SET "code" = 'X-1' WHERE "id" = '${e}'`)).rejects.toThrow(/DMS_EMPLOYEE_IMMUTABLE/);
    await expect(prisma.$executeRawUnsafe(`UPDATE "employees" SET "nid" = 'DUMMY-NID-0001' WHERE "id" = '${e}'`)).rejects.toThrow(/DMS_EMPLOYEE_LEGACY_FIELD/);
    await expect(prisma.$executeRawUnsafe(`UPDATE "employees" SET "salary" = 1 WHERE "id" = '${e}'`)).rejects.toThrow(/DMS_EMPLOYEE_LEGACY_FIELD/);
    await expect(prisma.$executeRawUnsafe(`INSERT INTO "employees" ("id","code","name","nid","updatedAt") VALUES ('e-legacy','T6-LEG','x','DUMMY-NID-0002',now())`))
      .rejects.toThrow(/DMS_EMPLOYEE_LEGACY_FIELD/);
    await expect(prisma.$executeRawUnsafe(`UPDATE "employees" SET "department" = ' Sales ' WHERE "id" = '${e}'`)).rejects.toThrow(/employees_department/);
    await expect(prisma.$executeRawUnsafe(`UPDATE "employees" SET "exitDate" = '2025-12-31' WHERE "id" = '${e}'`)).rejects.toThrow(/employees_exit_after_join/);
    await prisma.$executeRawUnsafe(`UPDATE "employees" SET "department" = 'Sales', "exitDate" = '2027-01-31' WHERE "id" = '${e}'`);
    const row = await prisma.employee.findUniqueOrThrow({ where: { id: e } });
    expect(row).toMatchObject({ department: "Sales" });
    expect(Object.keys(row)).not.toContain("nid");
    expect(Object.keys(row)).not.toContain("salary");
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("salary structures (S2, S4, Q2)", () => {
  it("need salary:CREATE, start on a month's first day, are never deleted, and components need a positive amount", async () => {
    const e = await makeEmployee("struct");
    await expect(structure(e, "2026-07-01", "20000", [], manager)).rejects.toThrow(/salary:CREATE/);
    await expect(structure(e, "2026-07-15", "20000")).rejects.toThrow(/ess_month_start/);
    await expect(structure(e, "2026-07-01", "20000", [{ name: "House rent", type: "ALLOWANCE", amount: "0" }])).rejects.toThrow(/essc_amount/);
    const s = await structure(e, "2026-07-01", "20000", [{ name: "House rent", type: "ALLOWANCE", amount: "2000" }]);
    await expect(ownerDb.$executeRawUnsafe(`DELETE FROM "employee_salary_structures" WHERE "id" = '${s.id}'`)).rejects.toThrow(/never deleted/);
    await expect(prisma.$executeRawUnsafe(`UPDATE "employee_salary_structures" SET "employeeId" = '${emp.guard}' WHERE "id" = '${s.id}'`)).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(prisma.$executeRawUnsafe(`UPDATE "employee_salary_structures" SET "gross" = 21000 WHERE "id" = '${s.id}'`)).rejects.toThrow(/salary:CREATE/);
    await prisma.$executeRawUnsafe(`UPDATE "employee_salary_structures" SET "gross" = 21000, "updatedById" = '${maker2.user.id}' WHERE "id" = '${s.id}'`);
  });

  it("Q2: no structure for an employee inactive without an exit date (existing row kept); allowed once the exit date is entered", async () => {
    const e = await makeEmployee("q2");
    // A legacy-style inactive row without an exit date: since 6b the P2 guard refuses making one, so the test DB (only)
    // creates it with the guard briefly off, as a row from before migration 20261220001000 would be.
    await ownerDb.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "employees" DISABLE TRIGGER "employees_guard"`);
      await tx.$executeRawUnsafe(`UPDATE "employees" SET "status" = 'INACTIVE' WHERE "id" = '${e}'`);
      await tx.$executeRawUnsafe(`ALTER TABLE "employees" ENABLE TRIGGER "employees_guard"`);
    });
    await expect(structure(e, "2026-07-01", "15000")).rejects.toThrow(/DMS_SALARY_STRUCTURE_EXIT_DATE_REQUIRED/);
    const row = await prisma.employee.findUniqueOrThrow({ where: { id: e } });
    expect(row).toMatchObject({ status: "INACTIVE", exitDate: null }); // unchanged, no exit date inferred
    await prisma.employee.update({ where: { id: e }, data: { exitDate: d("2026-09-30") } });
    await structure(e, "2026-07-01", "15000");
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("salary sheets: drafts, submission, approval and posting (S3, S5, S7, S10b, P4, P7)", () => {
  it("P7 boundary: approval only from the 1st of the next month (the last day itself is refused)", async () => {
    const r = await one<{ a: boolean; b: boolean; c: boolean }>(
      `SELECT dms_salary_month_closed('2026-11-30', '2026-11-29') a, dms_salary_month_closed('2026-11-30', '2026-11-30') b, dms_salary_month_closed('2026-11-30', '2026-12-01') c`);
    expect(r).toEqual({ a: false, b: false, c: true });
  });

  it("a sheet starts as a draft by a salary:CREATE user, never for a future month, and the APPROVED status does not exist (P4)", async () => {
    await expect(prisma.$executeRawUnsafe(`INSERT INTO "salary_sheets" ("id","sheetNo","month","periodEnd","status","createdById","calculatedById")
      VALUES ('ss-x1','SAL-X1','2026-10-01','2026-10-31','SUBMITTED','${maker1.user.id}','${maker1.user.id}')`)).rejects.toThrow(/starts as a draft/);
    await expect(prisma.$executeRawUnsafe(`INSERT INTO "salary_sheets" ("id","sheetNo","month","periodEnd","createdById","calculatedById")
      VALUES ('ss-x2','SAL-X2','2026-10-01','2026-10-31','${manager.user.id}','${manager.user.id}')`)).rejects.toThrow(/salary:CREATE/);
    await expect(prisma.$executeRawUnsafe(`INSERT INTO "salary_sheets" ("id","sheetNo","month","periodEnd","createdById","calculatedById")
      VALUES ('ss-x3','SAL-X3','2027-01-01','2027-01-31','${maker1.user.id}','${maker1.user.id}')`)).rejects.toThrow(/during or after its month/);
    await expect(prisma.$executeRawUnsafe(`INSERT INTO "salary_sheets" ("id","sheetNo","month","periodEnd","createdById","calculatedById")
      VALUES ('ss-x4','SAL-X4','2026-10-01','2026-10-30','${maker1.user.id}','${maker1.user.id}')`)).rejects.toThrow(/ss_period_end/);
    await expect(prisma.$executeRawUnsafe(`UPDATE "salary_sheets" SET "status" = 'APPROVED'`)).rejects.toThrow(/invalid input value for enum/);
    const labels = await prisma.$queryRawUnsafe<{ l: string }[]>(`SELECT unnest(enum_range(NULL::"SalarySheetStatus"))::text l`);
    expect(labels.map((x) => x.l)).toEqual(["DRAFT", "SUBMITTED", "POSTED", "REVERSED"]);
  });

  it("draft lines need the acting salary:CREATE user, an eligible employee, the structure in force and its gross; sums are checked at commit", async () => {
    const e = await makeEmployee("lines");
    const late = await makeEmployee("late-joiner", "2026-12-01");
    const s = await structure(e, "2026-03-01", "30000", [{ name: "Transport", type: "ALLOWANCE", amount: "1500" }]);
    const sl = await structure(late, "2026-03-01", "10000");
    const sheet = await draft("2026-03-01", []);
    // No acting user: refused.
    await expect(withTx((tx) => addLine(tx, sheet.id, { employeeId: e, structureId: s.id, gross: "30000" }))).rejects.toThrow(/recorded as an editor/);
    await expect(act(manager.user.id, (tx) => addLine(tx, sheet.id, { employeeId: e, structureId: s.id, gross: "30000" }))).rejects.toThrow(/recorded as an editor/);
    await expect(act(maker1.user.id, (tx) => addLine(tx, sheet.id, { employeeId: e, structureId: s.id, gross: "29000" }))).rejects.toThrow(/structure in force/);
    await expect(act(maker1.user.id, (tx) => addLine(tx, sheet.id, { employeeId: late, structureId: sl.id, gross: "10000" }))).rejects.toThrow(/not eligible/);
    // Component sums are checked at commit.
    await expect(act(maker1.user.id, async (tx) => {
      const l = await tx.salarySheetLine.create({ data: { sheetId: sheet.id, employeeId: e, structureId: s.id, gross: "30000", allowances: "1500", deductions: "0", net: "31500" } });
      await tx.salarySheetLineComponent.create({ data: { lineId: l.id, name: "Transport", type: "ALLOWANCE", amount: "1000", recurring: true } });
    })).rejects.toThrow(/sums of its components/);
    await expect(act(maker1.user.id, (tx) => tx.salarySheetLine.create({ data: { sheetId: sheet.id, employeeId: e, structureId: s.id, gross: "30000", allowances: "0", deductions: "0", net: "31000" } })))
      .rejects.toThrow(/ssl_formula/);
    await act(maker2.user.id, (tx) => addLine(tx, sheet.id, { employeeId: e, structureId: s.id, gross: "30000", comps: [{ name: "Transport", type: "ALLOWANCE", amount: "1500" }] }));
    const editors = await prisma.salarySheetEditor.findMany({ where: { sheetId: sheet.id } });
    expect(editors.map((x) => x.userId)).toEqual([maker2.user.id]);
    await expect(ownerDb.$executeRawUnsafe(`DELETE FROM "salary_sheet_editors" WHERE "sheetId" = '${sheet.id}'`)).rejects.toThrow(/never removed/);
    await expect(prisma.$executeRawUnsafe(`UPDATE "salary_sheet_editors" SET "userId" = '${maker1.user.id}' WHERE "sheetId" = '${sheet.id}'`)).rejects.toThrow(/never changes/);
    await expect(ownerDb.$executeRawUnsafe(`DELETE FROM "salary_sheets" WHERE "id" = '${sheet.id}'`)).rejects.toThrow(/never deleted/);
  });

  it("submission needs the sheet's own pending request, a line with pay and up-to-date structures; the structure is then locked", async () => {
    const e = await makeEmployee("submit");
    const s = await structure(e, "2026-04-01", "25000", [{ name: "Mobile", type: "ALLOWANCE", amount: "500" }]);
    const zero = await makeEmployee("zero");
    const sz = await structure(zero, "2026-04-01", "0");
    const zeroSheet = await draft("2026-04-01", [{ employeeId: zero, structureId: sz.id, gross: "0" }]);
    await expect(submit(zeroSheet.id)).rejects.toThrow(/at least one employee with pay/);
    await expect(prisma.$executeRawUnsafe(`UPDATE "salary_sheets" SET "status" = 'SUBMITTED', "submittedById" = '${maker1.user.id}', "approvalId" = 'nope' WHERE "id" = '${zeroSheet.id}'`))
      .rejects.toThrow(/own salary sheet approval request/);
    // A stale recurring component (missing from the line) is refused at submission.
    const stale = await act(maker1.user.id, async (tx) => {
      const sh = await tx.salarySheet.findUniqueOrThrow({ where: { id: zeroSheet.id } });
      await addLine(tx, sh.id, { employeeId: e, structureId: s.id, gross: "25000" });
      return sh;
    });
    await expect(submit(stale.id)).rejects.toThrow(/DMS_SALARY_STALE/);
    await act(maker1.user.id, async (tx) => {
      const l = await tx.salarySheetLine.findFirstOrThrow({ where: { sheetId: stale.id, employeeId: e } });
      await tx.salarySheetLineComponent.create({ data: { lineId: l.id, name: "Mobile", type: "ALLOWANCE", amount: "500", recurring: true } });
      await tx.salarySheetLine.update({ where: { id: l.id }, data: { allowances: "500", net: "25500" } });
    });
    await submit(stale.id);
    // Locked once submitted: no change to the structure or its components, no line change.
    await expect(prisma.$executeRawUnsafe(`UPDATE "employee_salary_structures" SET "gross" = 1, "updatedById" = '${maker1.user.id}' WHERE "id" = '${s.id}'`)).rejects.toThrow(/DMS_SALARY_STRUCTURE_LOCKED/);
    await expect(ownerDb.$executeRawUnsafe(`DELETE FROM "employee_salary_structure_components" WHERE "structureId" = '${s.id}'`)).rejects.toThrow(/DMS_SALARY_STRUCTURE_LOCKED/);
    // No new structure in force on or before the submitted month either (S4).
    await expect(structure(e, "2026-02-01", "26000")).rejects.toThrow(/DMS_SALARY_STRUCTURE_LOCKED/);
    await structure(e, "2026-05-01", "26000"); // a later month is fine
    await expect(act(maker1.user.id, (tx) => tx.salarySheetLine.updateMany({ where: { sheetId: stale.id }, data: { note: "x" } }))).rejects.toThrow(/only a draft/);
    // Rejection returns the sheet to draft, in the same transaction (P4).
    const req = await prisma.salarySheet.findUniqueOrThrow({ where: { id: stale.id } });
    await expect(withTx((tx) => decideApprovalIn(tx, accountant.auth, req.approvalId!, "REJECTED", "Wrong figures", meta))).rejects.toThrow(/returns to draft in the same transaction/);
    await withTx(async (tx) => {
      await decideApprovalIn(tx, accountant.auth, req.approvalId!, "REJECTED", "Wrong figures", meta);
      await tx.salarySheet.update({ where: { id: stale.id }, data: { status: "DRAFT", submittedById: null, approvalId: null } });
    });
    expect((await prisma.salarySheet.findUniqueOrThrow({ where: { id: stale.id } })).status).toBe("DRAFT");
  });

  it("P7: approving the current month fails, nothing is recorded and the sheet stays SUBMITTED with its request pending", async () => {
    const e = await makeEmployee("p7");
    const s = await structure(e, "2026-12-01", "18000");
    const sheet = await draft("2026-12-01", [{ employeeId: e, structureId: s.id, gross: "18000" }]);
    const req = await submit(sheet.id); // S3: submission during the month is allowed
    const journals = await prisma.journalEntry.count();
    await expect(approveAndPost(sheet.id, accountant)).rejects.toThrow(/DMS_SALARY_MONTH_OPEN: salary for Dec 2026 can be approved from 01-01-2027/);
    expect((await prisma.salarySheet.findUniqueOrThrow({ where: { id: sheet.id } })).status).toBe("SUBMITTED");
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe("PENDING");
    expect(await prisma.journalEntry.count()).toBe(journals);
  });

  it("P4: an approval without the posting is refused at commit", async () => {
    const e = await makeEmployee("p4");
    const s = await structure(e, "2026-05-01", "12000");
    const sheet = await draft("2026-05-01", [{ employeeId: e, structureId: s.id, gross: "12000" }]);
    const req = await submit(sheet.id);
    await expect(approve(req.id, accountant)).rejects.toThrow(/recorded only with the posting/);
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe("PENDING");
  });

  it("S7 makers and S10b own line are refused as approver; the database refuses a forged post; the journal must match", async () => {
    const e = await makeEmployee("s7");
    const own = await makeEmployee("s10b");
    const s = await structure(e, "2026-09-01", "22000");
    const so = await structure(own, "2026-09-01", "16000");
    const sheet = await draft("2026-09-01", [{ employeeId: e, structureId: s.id, gross: "22000" }], maker1);
    // maker2 edits the draft, maker3 submits it.
    await act(maker2.user.id, (tx) => addLine(tx, sheet.id, { employeeId: own, structureId: so.id, gross: "16000" }));
    await submit(sheet.id, maker3);
    const reqId = (await prisma.salarySheet.findUniqueOrThrow({ where: { id: sheet.id } })).approvalId!;
    // Forged posting by direct SQL (no approval, no journal).
    await expect(prisma.$executeRawUnsafe(`UPDATE "salary_sheets" SET "status" = 'POSTED', "approvedById" = '${accountant.user.id}', "approvedAt" = now(), "postedAt" = now(), "journalEntryId" = 'nope' WHERE "id" = '${sheet.id}'`))
      .rejects.toThrow(/DMS_APPROVAL_REQUIRED|foreign key/);
    // S10b: the approver's login is linked to an employee on the sheet.
    await prisma.user.update({ where: { id: adminC.user.id }, data: { employeeId: own } });
    await expect(approveAndPost(sheet.id, adminC)).rejects.toThrow(/DMS_SALARY_OWN_LINE/);
    await prisma.user.update({ where: { id: adminC.user.id }, data: { employeeId: null } });
    // A journal not dated the month's last day is refused at commit.
    await expect(approveAndPost(sheet.id, accountant, { journalDate: "2026-10-01" })).rejects.toThrow(/dated the month's last day/);
    expect((await prisma.salarySheet.findUniqueOrThrow({ where: { id: sheet.id } })).status).toBe("SUBMITTED");
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: reqId } })).status).toBe("PENDING");
    // Approved and posted by an independent approver (P4): Dr 6100 / Cr 2410 per employee, dated 30-09-2026.
    const je = await approveAndPost(sheet.id, accountant);
    const posted = await prisma.salarySheet.findUniqueOrThrow({ where: { id: sheet.id } });
    expect(posted).toMatchObject({ status: "POSTED", approvedById: accountant.user.id, journalEntryId: je.id });
    expect(dbDateToISO(je.date)).toBe("2026-09-30");
    const lines = await prisma.journalLine.findMany({ where: { journalEntryId: je.id }, include: { account: { select: { code: true } } } });
    expect(lines.map((l) => `${l.account.code}:${l.debit}:${l.credit}:${l.employeeId === e ? "e" : l.employeeId === own ? "own" : "?"}`).sort())
      .toEqual(["2410:0:16000:own", "2410:0:22000:e", "6100:16000:0:own", "6100:22000:0:e"]);
    // A posted sheet never changes; its lines neither.
    await expect(prisma.$executeRawUnsafe(`UPDATE "salary_sheets" SET "calculatedById" = '${maker2.user.id}' WHERE "id" = '${sheet.id}'`)).rejects.toThrow(/posted salary sheet never changes/);
    await expect(act(maker1.user.id, (tx) => tx.salarySheetLine.updateMany({ where: { sheetId: sheet.id }, data: { note: "x" } }))).rejects.toThrow(/only a draft/);
  });

  it("S7: the creator, an editor and the submitter are refused as approvers, even with salary:APPROVE", async () => {
    const e = await makeEmployee("s7b");
    const s = await structure(e, "2026-10-01", "20000", [], adminB);
    const sheet = await draft("2026-10-01", [{ employeeId: e, structureId: s.id, gross: "20000" }], adminB); // creator: adminB
    await act(adminC.user.id, async (tx) => { // editor: adminC
      await tx.salarySheetLine.updateMany({ where: { sheetId: sheet.id }, data: { note: "checked" } });
    });
    await submit(sheet.id, maker1); // submitter: maker1 (no salary:APPROVE anyway)
    await expect(approveAndPost(sheet.id, adminB)).rejects.toThrow(/DMS_SALARY_MAKER/);
    await expect(approveAndPost(sheet.id, adminC)).rejects.toThrow(/DMS_SALARY_MAKER/);
    await expect(approveAndPost(sheet.id, maker1)).rejects.toThrow(/You cannot approve or reject your own request/);
    await expect(approveAndPost(sheet.id, manager)).rejects.toThrow(/You do not have permission to perform this action/);
    expect((await prisma.salarySheet.findUniqueOrThrow({ where: { id: sheet.id } })).status).toBe("SUBMITTED");
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("payments, payment reversals and sheet reversals (S5-pay, S6, S8, S9, S10, S10b, P1, P3, P5, Q1, Q3, O1)", () => {
  let nov: Awaited<ReturnType<typeof postedSheet>>;
  let big = "";
  let small = "";

  beforeAll(async () => {
    await setThreshold("50000");
    big = await makeEmployee("big");
    small = await makeEmployee("small");
    const sb = await structure(big, "2026-11-01", "60000");
    const ss = await structure(small, "2026-11-01", "20000", [{ name: "Late", type: "DEDUCTION", amount: "1000" }]);
    nov = await postedSheet("2026-11-01", [
      { employeeId: big, structureId: sb.id, gross: "60000" },
      { employeeId: small, structureId: ss.id, gross: "20000", comps: [{ name: "Late", type: "DEDUCTION", amount: "1000" }] },
    ]);
  });
  const lineOf = (e: string) => nov.lines.find((l) => l.employeeId === e)!;

  it("pays a posted line in parts, never above its net, never dated before the month's end, never to the recorder's own employee record", async () => {
    const l = lineOf(small); // net 19000
    await expect(pay(l.id, "19000.01")).rejects.toThrow(/DMS_SALARY_OVERPAID/);
    await expect(pay(l.id, "100", accountant, "2026-11-29")).rejects.toThrow(/on or after the salary month's last day/);
    await expect(pay(l.id, "100", manager)).rejects.toThrow(/salary:POST/);
    await prisma.user.update({ where: { id: adminC.user.id }, data: { employeeId: small } });
    await expect(pay(l.id, "100", adminC)).rejects.toThrow(/DMS_SALARY_OWN_PAYMENT/);
    const p1 = await pay(l.id, "9000");
    await pay(l.id, "10000");
    await expect(pay(l.id, "0.01")).rejects.toThrow(/DMS_SALARY_OVERPAID/);
    await expect(prisma.$executeRawUnsafe(`UPDATE "salary_payments" SET "amount" = 1 WHERE "id" = '${p1.id}'`)).rejects.toThrow(/never changed or deleted/);
    await expect(ownerDb.$executeRawUnsafe(`DELETE FROM "salary_payments" WHERE "id" = '${p1.id}'`)).rejects.toThrow(/never changed or deleted/);
  });

  it("P5, Q3: the recorder and the payee's login never reverse a payment; another salary:APPROVE user may, at or below the threshold", async () => {
    const l = lineOf(small);
    const p = (await prisma.salaryPayment.findMany({ where: { sheetLineId: l.id }, orderBy: { createdAt: "asc" } }))[0];
    await expect(reversePayment(p.id, accountant)).rejects.toThrow(/DMS_SALARY_RECORDER/);
    await expect(reversePayment(p.id, adminC)).rejects.toThrow(/DMS_SALARY_OWN_PAYMENT/); // adminC is linked to the payee
    await expect(reversePayment(p.id, maker1)).rejects.toThrow(/salary:APPROVE/);
    // A raw reversal without the reversal document is refused at commit.
    await expect(withTx((tx) => reverseJournal(tx, p.journalEntryId, { date: TODAY, reason: "raw", userId: adminB.user.id }))).rejects.toThrow(/DMS_REVERSAL_INVALID/);
    await reversePayment(p.id, adminB);
    await expect(reversePayment(p.id, adminB)).rejects.toThrow(/already reversed|unique/i);
    // The unpaid net rises again and can be paid.
    await pay(l.id, "9000");
  });

  it("Q1, P5, Q3 above the threshold: the recorder may request; the recorder and the payee's login cannot decide (direct SQL refusal); an independent approver can", async () => {
    const l = lineOf(big);
    const p = await pay(l.id, "60000");
    await expect(reversePayment(p.id, adminB)).rejects.toThrow(/needs an independent approval/);
    const req = await requestFor("SALARY_PAYMENT_REVERSAL", "SalaryPayment", p.id, accountant); // Q1: the recorder submits
    // The recorder cannot decide it (P5): canDecide passes at type level, the database refuses the record.
    expect(canDecide(accountant.auth, "SALARY_PAYMENT_REVERSAL")).toBe(true);
    await expect(withTx(async (tx) => { await tx.$executeRawUnsafe(`UPDATE "approval_requests" SET "status" = 'APPROVED', "decidedById" = '${accountant.user.id}', "decidedAt" = now() WHERE "id" = '${req.id}'`); }))
      .rejects.toThrow(/approval_not_self|not an active user allowed to decide/);
    // Q3: the payee's login cannot decide it.
    await prisma.user.update({ where: { id: adminC.user.id }, data: { employeeId: big } });
    // Step 6d adds the application's record-level check (decideApprovalIn), which refuses first; the database still
    // refuses the same decision written directly.
    await expect(approve(req.id, adminC)).rejects.toThrow(/your own salary, so another user must decide its reversal \(Q3\)/);
    await expect(withTx(async (tx) => { await tx.$executeRawUnsafe(`UPDATE "approval_requests" SET "status" = 'APPROVED', "decidedById" = '${adminC.user.id}', "decidedAt" = now() WHERE "id" = '${req.id}'`); }))
      .rejects.toThrow(/not an active user allowed to decide SALARY_PAYMENT_REVERSAL/);
    expect((await one<{ ok: boolean }>(`SELECT dms_may_decide('${adminC.user.id}', 'SALARY_PAYMENT_REVERSAL', 'SalaryPayment', '${p.id}') ok`)).ok).toBe(false);
    expect((await one<{ ok: boolean }>(`SELECT dms_may_decide('${accountant.user.id}', 'SALARY_PAYMENT_REVERSAL', 'SalaryPayment', '${p.id}') ok`)).ok).toBe(false);
    expect((await one<{ ok: boolean }>(`SELECT dms_may_decide('${adminB.user.id}', 'SALARY_PAYMENT_REVERSAL', 'SalaryPayment', '${p.id}') ok`)).ok).toBe(true);
    expect((await one<{ ok: boolean }>(`SELECT dms_may_decide('${adminB.user.id}', 'SALARY_PAYMENT_REVERSAL', 'Doc', '${p.id}') ok`)).ok).toBe(false);
    await prisma.user.update({ where: { id: adminC.user.id }, data: { employeeId: null } });
    await approve(req.id, adminB);
    // The recorder still cannot record the reversal with the approved request.
    await expect(reversePayment(p.id, accountant, req.id)).rejects.toThrow(/DMS_SALARY_RECORDER/);
    await reversePayment(p.id, adminC, req.id);
    await expect(reversePayment(p.id, admin, req.id)).rejects.toThrow(/already reversed|unique/i);
  });

  it("P3 / C2: a sheet with any payment, even one later reversed, cannot be reversed as a whole", async () => {
    await expect(reverseSheet(nov.id, adminB)).rejects.toThrow(/DMS_SALARY_SHEET_PAID/);
  });

  it("P1, S8: a never-paid sheet at or below the threshold is reversed directly by a non-poster with a reason; a new sheet may then be made for the month", async () => {
    const e = await makeEmployee("rev");
    const s = await structure(e, "2026-08-01", "14000");
    const sheet = await postedSheet("2026-08-01", [{ employeeId: e, structureId: s.id, gross: "14000" }], accountant);
    await expect(reverseSheet(sheet.id, accountant)).rejects.toThrow(/whose approval posted this salary sheet cannot reverse it directly/);
    await expect(reverseSheet(sheet.id, maker1)).rejects.toThrow(/salary:APPROVE/);
    await expect(withTx((tx) => reverseJournal(tx, sheet.journalEntryId!, { date: TODAY, reason: "raw", userId: adminB.user.id }))).rejects.toThrow(/DMS_REVERSAL_INVALID/);
    await expect(withTx(async (tx) => {
      const je = await reverseJournal(tx, sheet.journalEntryId!, { date: TODAY, reason: "Wrong month", userId: adminB.user.id });
      await tx.salarySheetReversal.create({ data: { reversalNo: "SAR-NOSTATUS", sheetId: sheet.id, reason: "Wrong month", date: d(TODAY), createdById: adminB.user.id, journalEntryId: je.id } });
    })).rejects.toThrow(/marks its sheet reversed/);
    await expect(prisma.salarySheetReversal.create({ data: { reversalNo: "SAR-BLANK", sheetId: sheet.id, reason: " ", date: d(TODAY), createdById: adminB.user.id } })).rejects.toThrow(/ssr_reason|DMS_/);
    await reverseSheet(sheet.id, adminB);
    expect((await prisma.salarySheet.findUniqueOrThrow({ where: { id: sheet.id } })).status).toBe("REVERSED");
    await expect(prisma.$executeRawUnsafe(`UPDATE "salary_sheets" SET "status" = 'POSTED' WHERE "id" = '${sheet.id}'`)).rejects.toThrow(/reversed salary sheet never changes/);
    expect(await one<{ b: string }>(`SELECT dms_payroll_balance('${e}')::text b`)).toEqual({ b: "0.00" });
    // S8: a new sheet for the reversed month.
    const again = await draft("2026-08-01", [{ employeeId: e, structureId: s.id, gross: "14000" }]);
    expect(again.status).toBe("DRAFT");
  });

  it("P1, O1 above the threshold: an approved SALARY_SHEET_REVERSAL request, requester ≠ approver; the original poster may approve another user's request", async () => {
    const e = await makeEmployee("rev-big");
    const s = await structure(e, "2026-07-01", "70000");
    const sheet = await postedSheet("2026-07-01", [{ employeeId: e, structureId: s.id, gross: "70000" }], accountant);
    await expect(reverseSheet(sheet.id, adminB)).rejects.toThrow(/needs an independent approval/);
    const req = await requestFor("SALARY_SHEET_REVERSAL", "SalarySheet", sheet.id, adminB);
    await expect(approve(req.id, adminB)).rejects.toThrow(/You cannot approve or reject your own request/);
    await expect(approve(req.id, manager)).rejects.toThrow(/You do not have permission to perform this action/);
    await approve(req.id, accountant); // O1: the sheet's original poster approves another user's request
    await reverseSheet(sheet.id, adminB, req.id);
    expect((await prisma.salarySheet.findUniqueOrThrow({ where: { id: sheet.id } })).status).toBe("REVERSED");
  });

  it("db:verify passes on all of this and its count is fixed at 62", async () => {
    const results = await runChecks(process.env.DATABASE_URL!);
    expect(results.length).toBe(62); // + 1 Phase 6 attachment check + 2 Phase 6 reversal checks // + 2 Phase 5 Step 7 messaging checks + 8 Phase 5 Step 9 field-cash, assignment and opt-out checks + 1 Step 10a commission payment reversal check + 1 Phase 6 database role check
    const failed = results.filter((r) => !r.ok);
    expect(failed, JSON.stringify(failed, null, 2)).toEqual([]);
  });

  it("db:verify reports a forged salary line by document number and employee code, never by amount", async () => {
    const forge = (delta: string) => ownerTx(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "salary_sheet_lines" DISABLE TRIGGER USER`);
      await tx.$executeRawUnsafe(`UPDATE "salary_sheet_lines" SET "gross" = "gross" + ${delta}, "net" = "net" + ${delta} WHERE "id" = '${lineOf(small).id}'`);
      await tx.$executeRawUnsafe(`ALTER TABLE "salary_sheet_lines" ENABLE TRIGGER USER`);
    });
    await forge("1");
    try {
      const bad = (await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok);
      expect(bad.map((r) => r.name).join("\n")).toMatch(/Salaries Payable \(Payroll\) per employee/);
      expect(bad.map((r) => r.name).join("\n")).toMatch(/posted sheets' journals equal their lines/);
      for (const r of bad) for (const p of r.problems) expect(p).not.toMatch(/\d{3,}\.\d{2}|19001/);
    } finally {
      await forge("-1");
    }
    expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
  });

  it("every new table refuses TRUNCATE", async () => {
    for (const t of ["employee_salary_structures", "employee_salary_structure_components", "salary_sheets", "salary_sheet_editors", "salary_sheet_lines",
      "salary_sheet_line_components", "salary_payments", "salary_sheet_reversals", "salary_payment_reversals"]) {
      await expect(ownerDb.$executeRawUnsafe(`TRUNCATE "${t}" CASCADE`), t).rejects.toThrow();
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("canDecide parity — salary reversals (type level, §4.5.1)", () => {
  it("canDecide(auth, type) equals dms_may_decide(user, type, NULL, NULL) for every role and custom user, for the three salary types", async () => {
    // Step 10c: a type added later must be compared too.
    const inDb = await prisma.$queryRaw<{ t: string }[]>`SELECT unnest(enum_range(NULL::"ApprovalType"))::text AS t`;
    expect([...new Set<string>([...TYPE_LEVEL, ...OTHER_TYPES])].sort()).toEqual(inDb.map((r) => r.t).sort());
    const users: Record<string, Who> = { SUPER_ADMIN: admin };
    for (const code of ROLE_CODES.filter((c) => c !== "SUPER_ADMIN")) users[code] = await userWithRole(code);
    users.APPROVALS_AND_SALARY = await userWithCustomRole("P6_APPR_SAL", [["approvals", "APPROVE"], ["salary", "APPROVE"]]);
    users.SALARY_WITHOUT_APPROVALS = await userWithCustomRole("P6_SAL_ONLY", [["salary", "APPROVE"]]);
    users.APPROVALS_WITHOUT_SALARY = await userWithCustomRole("P6_APPR_ONLY", [["approvals", "APPROVE"], ["accounting", "APPROVE"], ["sr", "APPROVE"]]);
    users.SALARY_MAKER = maker1;
    for (const [who, u] of Object.entries(users)) {
      for (const type of TYPE_LEVEL) {
        const sql = (await prisma.$queryRaw<{ ok: boolean }[]>`SELECT dms_may_decide(${u.user.id}, ${type}, NULL, NULL) AS ok`)[0].ok;
        expect(sql, `${who} ${type}`).toBe(canDecide(u.auth, type));
      }
      // The existing types keep their parity (same call as the Step 1 test).
      for (const type of OTHER_TYPES) {
        const sql = (await prisma.$queryRaw<{ ok: boolean }[]>`SELECT dms_may_decide(${u.user.id}, ${type}, 'Doc', 'doc-1') AS ok`)[0].ok;
        expect(sql, `${who} ${type}`).toBe(canDecide(u.auth, type));
      }
    }
    const yes = Object.entries(users).filter(([, u]) => canDecide(u.auth, "SALARY_PAYMENT_REVERSAL")).map(([k]) => k).sort();
    expect(yes).toEqual(["ACCOUNTANT", "ADMIN", "APPROVALS_AND_SALARY", "SUPER_ADMIN"]);
    for (const type of SALARY_TYPES) expect(Object.entries(users).filter(([, u]) => canDecide(u.auth, type)).map(([k]) => k).sort(), type).toEqual(yes);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("S13: the legacy NID and salary columns are never read", () => {
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((f) => {
      const p = path.join(dir, f);
      if (statSync(p).isDirectory()) return f === "generated" ? [] : sources(p);
      return /\.(ts|tsx)$/.test(f) ? [p] : [];
    });
  }
  const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  /** Balanced-parenthesis argument text of a call that starts at `open` (the index of "("). */
  function callArgs(s: string, open: number) {
    let depth = 0;
    for (let i = open; i < s.length; i += 1) {
      if (s[i] === "(") depth += 1;
      else if (s[i] === ")") { depth -= 1; if (depth === 0) return s.slice(open, i + 1); }
    }
    return s.slice(open);
  }

  it("a source scan of src/ finds no read of nid or the employee salary field and no whole-row employee load", () => {
    const root = path.resolve(import.meta.dirname, "../../src");
    const problems: string[] = [];
    for (const file of sources(root)) {
      const rel = path.relative(root, file);
      const s = stripComments(readFileSync(file, "utf8"));
      if (rel !== path.join("lib", "legacy-omit.ts")) {
        if (/\bnid\b/.test(s)) problems.push(`${rel}: mentions nid`);
        // The employee `salary` field. Excluded by name: the `salary` permission module, declared in lib/permissions.ts
        // and used elsewhere as the string key "salary" — not an employee field (plan §13).
        if (rel !== path.join("lib", "permissions.ts") && /\.salary\b|\bsalary\s*:\s*(true|\{|[a-zA-Z_$])|["']salary["']\s*\]/.test(s.replace(/["']salary["']\s*,/g, ""))) {
          for (const m of s.matchAll(/.*\bsalary\b.*/g)) if (!/["']salary["']/.test(m[0])) problems.push(`${rel}: salary field: ${m[0].trim()}`);
        }
      }
      if (/\bemployee\s*:\s*true\b/.test(s)) problems.push(`${rel}: employee: true`);
      if (/\bemployee\s*:\s*\{\s*include\b/.test(s)) problems.push(`${rel}: include of employee without select`);
      for (const m of s.matchAll(/\.employee\.(findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|findMany|create|update|upsert)\s*\(/g)) {
        const args = callArgs(s, m.index! + m[0].length - 1);
        if (!/\bselect\s*:/.test(args)) problems.push(`${rel}: ${m[0]}…) without select`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("the Prisma client omits both columns from every employee query", async () => {
    const e = await prisma.employee.findFirstOrThrow();
    expect(Object.keys(e)).not.toContain("nid");
    expect(Object.keys(e)).not.toContain("salary");
    const rep = await prisma.salesRepresentative.findFirst({ include: { employee: true } });
    if (rep) expect(Object.keys(rep.employee)).not.toContain("nid");
  });

  it("with synthetic legacy values, the SR/DSR list, detail, update and login-link change behave as before and never return or log them", async () => {
    const DUMMY_NID = "DUMMY-NID-9876543210";
    const DUMMY_SAL = "77777.77";
    const rep = await createRep(admin.auth, { name: "Legacy Rep", type: "SR", mobile: "01711111119", status: "ACTIVE" }, meta);
    const before = { detail: await getRep(rep.id), list: (await listReps({ page: 1, pageSize: 100, sort: "name", dir: "asc", search: "Legacy Rep" } as never)).rows };
    const repRow = await prisma.salesRepresentative.findUniqueOrThrow({ where: { id: rep.id } });
    // Synthetic legacy values (test database only): the guard refuses new values, so it is switched off for this one statement.
    await ownerTx(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "employees" DISABLE TRIGGER "employees_guard"`);
      await tx.$executeRawUnsafe(`UPDATE "employees" SET "nid" = '${DUMMY_NID}', "salary" = ${DUMMY_SAL} WHERE "id" = '${repRow.employeeId}'`);
      await tx.$executeRawUnsafe(`ALTER TABLE "employees" ENABLE TRIGGER "employees_guard"`);
    });
    const after = { detail: await getRep(rep.id), list: (await listReps({ page: 1, pageSize: 100, sort: "name", dir: "asc", search: "Legacy Rep" } as never)).rows };
    expect(after).toEqual(before);
    const auditStart = new Date();
    const upd = await updateRep(admin.auth, rep.id, { name: "Legacy Rep 2", type: "SR", mobile: "01711111119", status: "ACTIVE" }, meta);
    expect(upd).toMatchObject({ id: rep.id, name: "Legacy Rep 2", mobile: "01711111119", status: "ACTIVE", type: "SR" });
    const linker = await userWithRole("SALES_REPRESENTATIVE");
    expect(await setRepUser(admin.auth, rep.id, { userId: linker.user.id }, meta)).toEqual({ id: rep.id, userId: linker.user.id });
    expect(await setRepUser(admin.auth, rep.id, { userId: null }, meta)).toEqual({ id: rep.id, userId: null });
    const outputs = JSON.stringify([before, after, upd, await getRep(rep.id), await listReps({ page: 1, pageSize: 100, sort: "name", dir: "asc" } as never)]);
    expect(outputs).not.toContain(DUMMY_NID);
    expect(outputs).not.toContain("77777");
    const audits = await prisma.auditLog.findMany({ where: { entityId: rep.id, createdAt: { gte: auditStart } } });
    expect(audits.map((a) => a.action).sort()).toEqual(["LINK_USER", "UNLINK_USER", "UPDATE"]);
    const upAudit = audits.find((a) => a.action === "UPDATE")!;
    expect(Object.keys(upAudit.before as object).sort()).toEqual(["areaId", "code", "mobile", "name", "status", "supervisorId", "type"]);
    expect(JSON.stringify(audits)).not.toContain(DUMMY_NID);
    expect(JSON.stringify(audits)).not.toContain("77777");
    // Untouched by all of it.
    const raw = await one<{ nid: string; salary: string }>(`SELECT "nid", "salary"::text FROM "employees" WHERE "id" = '${repRow.employeeId}'`);
    expect(raw).toEqual({ nid: DUMMY_NID, salary: DUMMY_SAL });
  });
});
