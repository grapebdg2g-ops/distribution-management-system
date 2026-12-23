/**
 * Phase 5 Step 6c (docs/PHASE5_STEP6C_PLAN.md §9): salary structures, sheet generation, editing, recalculation,
 * submission, approval = posting, rejection, whole-sheet reversal, privacy, and OD-1 to OD-6, through the services,
 * the API and (for OD-1) direct SQL. The DB clock is real (Dec 2026 open); closed months come from a test-only
 * financial year 2025-26 and Jul–Nov 2026. Payments (P3) use the 6a database fixture: payment services arrive in 6d.
 */
import { existsSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { ownerDb, ownerTx } from "../owner-db";
import { createStructure, structureEmployees } from "@/server/modules/salary/structures";
import { editLine, generateSheet, getSheet, recalculateSheet, submitSheet } from "@/server/modules/salary/sheets";
import { reverseSheet } from "@/server/modules/salary/reversals";
import { decide } from "@/server/modules/approvals/decide";
import { postJournal, reverseJournal } from "@/server/posting/journal";
import { runChecks } from "../../scripts/verify-ledgers";
import { lockPeriod, requestClose, requestUnlock } from "@/server/modules/accounting/period";
import { dbDateToISO as dbDate } from "@/lib/dates";
import { TODAY, freshDb, fundAccount, meta, superAdmin, userWithCustomRole, userWithRole } from "../helpers";
import { call } from "../http";
import { GET as approvalsGet } from "@/app/api/v1/approvals/route";
import { POST as decisionPost } from "@/app/api/v1/approvals/[id]/decision/route";
import { GET as structuresGet, POST as structuresPost } from "@/app/api/v1/salary-structures/route";
import { PATCH as structurePatch } from "@/app/api/v1/salary-structures/[id]/route";
import { GET as sheetsGet, POST as sheetsPost } from "@/app/api/v1/salary-sheets/route";
import { GET as sheetGet } from "@/app/api/v1/salary-sheets/[id]/route";
import { PATCH as linePatch } from "@/app/api/v1/salary-sheets/[id]/lines/[lineId]/route";
import { POST as recalcPost } from "@/app/api/v1/salary-sheets/[id]/recalculate/route";
import { POST as submitPost } from "@/app/api/v1/salary-sheets/[id]/submit/route";
import { POST as reversePost } from "@/app/api/v1/salary-sheets/[id]/reverse/route";
import { GET as salaryApprovalsGet } from "@/app/api/v1/salary/approvals/route";

type Who = Awaited<ReturnType<typeof userWithRole>>;

let admin: Who; // Super Admin
let maker1: Who; // salary VIEW + CREATE only
let maker2: Who;
let accountant: Who; // salary ALL + approvals
let adminB: Who; // salary ALL + approvals
let adminC: Who; // salary ALL + approvals; linked to employee E5 (own line on every sheet)
let manager: Who; // approvals ALL, no salary
let salesManager: Who;
let dataEntry: Who;
let noSalary: Who; // custom role without salary:VIEW
let cash: { id: string; coaId: string };
const E: Record<string, string> = {};
const S: Record<string, string> = {}; // structures
const url = process.env.DATABASE_URL!;

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const err = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as { code: string; message: string; details?: Record<string, unknown> }; } throw new Error("expected a refusal"); };
const setThreshold = (v: string) => prisma.systemSetting.upsert({ where: { key: "posting.journalApprovalThreshold" }, update: { value: v }, create: { key: "posting.journalApprovalThreshold", value: v, group: "BUSINESS" } });
const gen = async (month: string, by: Who = maker1) => (await generateSheet(by.auth, { month }, meta)).id;
const approveReq = (approvalId: string, by: Who, decision: "APPROVED" | "REJECTED" = "APPROVED", note?: string) => decide(by.auth, approvalId, decision, note, meta);
const sheet = (id: string) => prisma.salarySheet.findUniqueOrThrow({ where: { id } });
async function submitted(month: string, by: Who = maker1) {
  const id = await gen(month, by);
  const r = await submitSheet(by.auth, id, meta);
  return { id, approvalId: r.approvalId };
}
async function posted(month: string, approver: Who = accountant) {
  const s = await submitted(month);
  await approveReq(s.approvalId, approver);
  return s;
}

async function employee(code: string, joinDate: string | null, status: "ACTIVE" | "INACTIVE" = "ACTIVE", exitDate: string | null = null) {
  const e = await prisma.employee.create({ data: { code, name: `Test Employee ${code}`, joinDate: joinDate ? d(joinDate) : null, exitDate: exitDate ? d(exitDate) : null, status }, select: { id: true } });
  return e.id;
}

/** 6a's DB-level payment fixture (payment services come in 6d). */
async function payFixture(lineId: string, amount: string) {
  return withTx(async (tx) => {
    const line = await tx.salarySheetLine.findUniqueOrThrow({ where: { id: lineId } });
    const id = `sp-6c-${Date.now()}`;
    const je = await postJournal(tx, {
      date: TODAY, source: "SALARY_PAYMENT", sourceId: id, narration: "Salary payment", userId: accountant.user.id,
      lines: [{ account: { key: "PAYROLL_PAYABLE" }, debit: amount, employeeId: line.employeeId }, { account: { id: cash.coaId }, credit: amount, employeeId: line.employeeId }],
    });
    return tx.salaryPayment.create({ data: { id, paymentNo: `SLP-6C-${Date.now()}`, date: d(TODAY), sheetLineId: lineId, employeeId: line.employeeId, moneyAccountId: cash.id, amount, createdById: accountant.user.id, journalEntryId: je.id } });
  });
}

beforeAll(async () => {
  await freshDb();
  admin = await superAdmin();
  maker1 = await userWithCustomRole("P6C_MAKER", [["salary", "VIEW"], ["salary", "CREATE"]]);
  maker2 = await userWithRole("P6C_MAKER");
  accountant = await userWithRole("ACCOUNTANT");
  adminB = await userWithRole("ADMIN");
  adminC = await userWithRole("ADMIN");
  manager = await userWithRole("MANAGER");
  salesManager = await userWithRole("SALES_MANAGER");
  dataEntry = await userWithRole("DATA_ENTRY_OPERATOR");
  noSalary = await userWithCustomRole("P6C_NO_SALARY", [["staff", "VIEW"], ["approvals", "VIEW"]]);
  const c = await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } });
  cash = { id: c.id, coaId: c.coaId };
  await fundAccount(cash.id, "5000000");
  // Closed months for posting: a test-only previous financial year (test database only).
  await prisma.financialYear.create({ data: { name: "FY 2025-26 (6c test)", startDate: d("2025-07-01"), endDate: d("2026-06-30") } });
  E.e1 = await employee("S6C-1", "2025-01-01");
  E.e2 = await employee("S6C-2", "2025-01-01");
  E.e3 = await employee("S6C-3", "2025-01-01"); // no structure
  E.e4 = await employee("S6C-4", null); // no join date (OD-6)
  E.e5 = await employee("S6C-5", "2025-01-01"); // adminC's own salary
  await prisma.user.update({ where: { id: adminC.user.id }, data: { employeeId: E.e5 } });
  S.e1 = (await createStructure(maker1.auth, { employeeId: E.e1, effectiveFrom: "2025-07-01", gross: "30000", components: [{ name: "House rent", type: "ALLOWANCE", amount: "2000" }, { name: "Provident fund", type: "DEDUCTION", amount: "500" }] }, meta)).id;
  S.e2 = (await createStructure(maker1.auth, { employeeId: E.e2, effectiveFrom: "2025-07-01", gross: "20000" }, meta)).id;
  S.e5 = (await createStructure(maker1.auth, { employeeId: E.e5, effectiveFrom: "2025-07-01", gross: "10000" }, meta)).id;
  await setThreshold("100000");
});

// ---------------------------------------------------------------------------------------------------------------
describe("structures (S4, Q2) through the service and the API", () => {
  it("refuses a second structure for the same month, a non-first day and 3 decimals; audits a creation", async () => {
    const dup = await call(structuresPost, "/api/v1/salary-structures", maker1, { method: "POST", body: { employeeId: E.e1, effectiveFrom: "2025-07-01", gross: "31000" }, idempotencyKey: "idem-6c-st-dup" });
    expect(dup.status).toBe(422);
    const notFirst = await call(structuresPost, "/api/v1/salary-structures", maker1, { method: "POST", body: { employeeId: E.e1, effectiveFrom: "2025-08-02", gross: "31000" }, idempotencyKey: "idem-6c-st-nf" });
    expect(notFirst.status).toBe(422);
    const decimals = await call(structuresPost, "/api/v1/salary-structures", maker1, { method: "POST", body: { employeeId: E.e1, effectiveFrom: "2025-08-01", gross: "31000.005" }, idempotencyKey: "idem-6c-st-dec" });
    expect(decimals.status).toBe(422);
    expect(await prisma.employeeSalaryStructure.count({ where: { employeeId: E.e1 } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entity: "SalaryStructure", action: "CREATE", entityId: S.e1 } })).toBe(1);
  });

  it("Q2: an inactive employee without an exit date gets no structure until the exit date is entered", async () => {
    const id = await ownerTx(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "employees" DISABLE TRIGGER "employees_guard"`);
      const e = await tx.employee.create({ data: { code: "S6C-Q2", name: "Test Employee Q2", joinDate: d("2025-01-01"), status: "INACTIVE" }, select: { id: true } });
      await tx.$executeRawUnsafe(`ALTER TABLE "employees" ENABLE TRIGGER "employees_guard"`);
      // As 6b's fixture: a row from before migration 20261220001000, recorded as legacy.
      await tx.$executeRawUnsafe(`ALTER TABLE "employee_p2_legacy_inactive" DISABLE TRIGGER "employee_p2_legacy_inactive_guard"`);
      await tx.$executeRawUnsafe(`INSERT INTO "employee_p2_legacy_inactive" ("employeeId") VALUES ('${e.id}')`);
      await tx.$executeRawUnsafe(`ALTER TABLE "employee_p2_legacy_inactive" ENABLE TRIGGER "employee_p2_legacy_inactive_guard"`);
      return e.id;
    });
    const e = await err(createStructure(maker1.auth, { employeeId: id, effectiveFrom: "2025-07-01", gross: "1000" }, meta));
    expect(e.message).toMatch(/exit date/i);
    expect((await structureEmployees()).find((x) => x.id === id)?.needsExitDate).toBe(true);
    // No exit date is ever inferred; the employee also never appears on a sheet (not eligible: inactive is fine, dates decide).
    expect((await prisma.employee.findUniqueOrThrow({ where: { id } })).exitDate).toBeNull();
  });

  it("the structure picker and the structures API return only the employee fields the form needs (S13)", async () => {
    // The form's picker (passed by the server page to the client): no dates, NID, phone or address.
    expect(Object.keys((await structureEmployees())[0]).sort()).toEqual(["code", "id", "name", "needsExitDate", "status"]);
    const r = await call(structuresGet, "/api/v1/salary-structures", maker1);
    expect(r.status).toBe(200);
    const row = (r.json.data as { rows: { employee: Record<string, unknown> }[] }).rows[0];
    expect(Object.keys(row.employee).sort()).toEqual(["code", "id", "name"]);
    expect(JSON.stringify(r.json)).not.toMatch(/"(nid|phone|address|joinDate|exitDate|emergencyContact)"/);
    // Without salary:VIEW the same request is refused (the full matrix is in "privacy of every salary endpoint").
    expect((await call(structuresGet, "/api/v1/salary-structures", manager)).status).toBe(403);
    // The unused employee picker endpoint (not in the approved API of §5.2) was removed in the 6c audit.
    expect(existsSync("src/app/api/v1/salary/employees/route.ts")).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("generate, edit, submit, approve = post (P4) and reverse directly", () => {
  let id = "";
  let approvalId = "";

  it("generates one line per eligible employee with a structure, with the two Not-included lists (S5, OD-6)", async () => {
    id = await gen("2025-07");
    const s = await getSheet(id, maker1.auth);
    expect(s.sheetNo).toMatch(/^SAL-/);
    expect(s.status).toBe("DRAFT");
    expect(s.lines.map((l) => l.code)).toEqual(["S6C-1", "S6C-2", "S6C-5"]);
    const e1 = s.lines.find((l) => l.code === "S6C-1")!;
    expect(e1).toMatchObject({ gross: "30000", allowances: "2000", deductions: "500", net: "31500" });
    // A Q2 legacy row (inactive, no exit date) still meets the dates: listed as having no structure (plan §9 row 3).
    expect(s.notIncluded!.noStructure.map((x) => x.code)).toEqual(["S6C-3", "S6C-Q2"]);
    expect(s.notIncluded!.checkDates.map((x) => x.code)).toEqual(["S6C-4"]);
    expect(s.total).toBe("61500.00");
    const g = await prisma.auditLog.findFirstOrThrow({ where: { entity: "SalarySheet", entityId: id, action: "GENERATE" } });
    expect(JSON.stringify(g.after)).not.toMatch(/30000|Test Employee/);
  });

  it("a second sheet for the month is refused; a future month is refused", async () => {
    expect((await err(gen("2025-07"))).code).toBe("CONFLICT");
    expect((await err(gen("2027-01"))).code).toMatch(/VALIDATION_ERROR|BUSINESS_RULE/);
  });

  it("edits one-time components; a negative net is a field error; an editor becomes a maker", async () => {
    const s = await getSheet(id);
    const line = s.lines.find((l) => l.code === "S6C-2")!;
    const neg = await call(linePatch, `/api/v1/salary-sheets/${id}/lines/${line.id}`, maker2, { method: "PATCH", body: { components: [{ name: "Advance", type: "DEDUCTION", amount: "20000.01" }] }, params: { id, lineId: line.id }, idempotencyKey: "idem-6c-ln-neg" });
    expect(neg.status).toBe(422);
    const ok = await call(linePatch, `/api/v1/salary-sheets/${id}/lines/${line.id}`, maker2, { method: "PATCH", body: { components: [{ name: "Overtime", type: "ALLOWANCE", amount: "1500.50" }], note: "July overtime" }, params: { id, lineId: line.id }, idempotencyKey: "idem-6c-ln-ok" });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect(ok.json.data).toMatchObject({ net: "21500.50" });
    expect((await prisma.salarySheetEditor.findMany({ where: { sheetId: id } })).map((e) => e.userId)).toContain(maker2.user.id);
  });

  it("submits (idempotent replay returns the same response); the request carries no amounts or names", async () => {
    const a = await call(submitPost, `/api/v1/salary-sheets/${id}/submit`, maker1, { method: "POST", body: {}, params: { id }, idempotencyKey: "idem-6c-sub-1" });
    const b = await call(submitPost, `/api/v1/salary-sheets/${id}/submit`, maker1, { method: "POST", body: {}, params: { id }, idempotencyKey: "idem-6c-sub-1" });
    expect(a.status).toBe(200);
    expect(b.json).toMatchObject({ replayed: true, data: { id } }); // the handler's replay (existing behaviour)
    const again = await call(submitPost, `/api/v1/salary-sheets/${id}/submit`, maker1, { method: "POST", body: {}, params: { id }, idempotencyKey: "idem-6c-sub-2" });
    expect(again.status).toBe(422);
    approvalId = (a.json.data as { approvalId: string }).approvalId;
    expect(await prisma.approvalRequest.count({ where: { entityId: id, status: "PENDING" } })).toBe(1);
    const req = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } });
    expect(req.reason).toBe(`Salary sheet ${(await sheet(id)).sheetNo} — Jul 2025`);
    expect(Object.keys(req.payload as object).sort()).toEqual(["employees", "month", "sheetNo"]);
    expect(JSON.stringify(req)).not.toMatch(/30000|21500|Test Employee/);
  });

  it("salary notifications go only to salary approvers; general lists exclude salary requests; others get 403", async () => {
    const notified = new Set((await prisma.notification.findMany({ where: { link: "/salary/approvals" } })).map((n) => n.userId));
    expect({ accountant: notified.has(accountant.user.id), adminB: notified.has(adminB.user.id), admin: notified.has(admin.user.id) }).toEqual({ accountant: true, adminB: true, admin: true });
    expect(notified.has(manager.user.id) || notified.has(salesManager.user.id) || notified.has(maker1.user.id)).toBe(false);
    const list = await call(approvalsGet, "/api/v1/approvals?status=PENDING", manager);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.json)).not.toContain(approvalId);
    const dec = await call(decisionPost, `/api/v1/approvals/${approvalId}/decision`, manager, { method: "POST", body: { decision: "APPROVED" }, params: { id: approvalId }, idempotencyKey: "idem-6c-mgr-dec" });
    expect(dec.status).toBe(403);
    expect((await sheet(id)).status).toBe("SUBMITTED");
  });

  it("makers and own-line users may not approve; the approval posts Dr 6100 / Cr 2410 per employee on periodEnd", async () => {
    expect((await err(approveReq(approvalId, maker1))).code).toBe("FORBIDDEN"); // no rights, and requester
    expect((await err(approveReq(approvalId, adminC))).code).toBe("FORBIDDEN"); // S10b
    expect(await prisma.auditLog.count({ where: { entityId: id, action: "APPROVE_REFUSED" } })).toBeGreaterThan(0);
    expect((await sheet(id)).status).toBe("SUBMITTED");
    await approveReq(approvalId, accountant);
    const s = await prisma.salarySheet.findUniqueOrThrow({ where: { id }, include: { journalEntry: { include: { lines: { include: { account: true } } } } } });
    expect(s).toMatchObject({ status: "POSTED", approvedById: accountant.user.id });
    const je = s.journalEntry!;
    expect(je.source).toBe("SALARY");
    expect(je.date.toISOString().slice(0, 10)).toBe("2025-07-31");
    expect(je.approvalRequestId).toBe(approvalId);
    expect(je.totalDebit.toString()).toBe("63000.5");
    expect(je.lines.every((l) => !!l.employeeId)).toBe(true);
    expect(je.lines.filter((l) => l.account.code === "6100").length).toBe(3);
    expect(je.lines.filter((l) => l.account.code === "2410").length).toBe(3);
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })).status).toBe("APPROVED");
    // A decided request cannot be decided again.
    expect((await err(approveReq(approvalId, adminB))).code).toMatch(/BUSINESS_RULE|CONFLICT/);
  });

  it("a structure a posted sheet used is locked; a later-month structure is allowed", async () => {
    const r = await call(structurePatch, `/api/v1/salary-structures/${S.e2}`, maker1, { method: "PATCH", body: { effectiveFrom: "2025-07-01", gross: "25000" }, params: { id: S.e2 }, idempotencyKey: "idem-6c-st-lock" });
    expect(r.status).toBe(422);
    expect((await prisma.employeeSalaryStructure.findUniqueOrThrow({ where: { id: S.e2 } })).gross.toString()).toBe("20000");
    const line = await prisma.salarySheetLine.findFirstOrThrow({ where: { sheetId: id, employeeId: E.e2 } });
    expect(line.gross.toString()).toBe("20000");
  });

  it("reverses directly at or below the threshold: not the poster, not an own-line user; mirror journal; month free again", async () => {
    expect((await err(reverseSheet(accountant.auth, id, { reason: "Wrong rates" }, meta))).code).toBe("FORBIDDEN"); // original poster (P1)
    expect((await err(reverseSheet(adminC.auth, id, { reason: "Wrong rates" }, meta))).code).toBe("FORBIDDEN"); // OD-1
    expect((await call(reversePost, `/api/v1/salary-sheets/${id}/reverse`, adminB, { method: "POST", body: { reason: " " }, params: { id }, idempotencyKey: "idem-6c-rv-empty" })).status).toBe(422);
    expect((await call(reversePost, `/api/v1/salary-sheets/${id}/reverse`, maker1, { method: "POST", body: { reason: "x" }, params: { id }, idempotencyKey: "idem-6c-rv-perm" })).status).toBe(403);
    expect(await prisma.auditLog.count({ where: { entityId: id, action: "REVERSE_REFUSED" } })).toBe(2);
    const r = await reverseSheet(adminB.auth, id, { reason: "Wrong rates" }, meta);
    expect(r.status).toBe("REVERSED");
    const rev = await prisma.salarySheetReversal.findUniqueOrThrow({ where: { sheetId: id }, include: { journalEntry: true } });
    expect(rev.reversalNo).toMatch(/^SAR-/);
    expect(rev.journalEntry!.totalDebit.toString()).toBe("63000.5");
    expect((await sheet(id)).status).toBe("REVERSED");
    const log = await prisma.auditLog.findFirstOrThrow({ where: { entityId: id, action: "REVERSE" } });
    expect(JSON.stringify(log.after)).toContain("salary:APPROVE");
    // S13 regression: the evidence key is exactly the permission name, with the right values; no employee field leaks.
    const auth = (log.after as { authorization: { permissions: Record<string, unknown>; actorId: string } }).authorization;
    expect(auth.actorId).toBe(adminB.user.id);
    expect(auth.permissions).toEqual({ "salary:APPROVE": true, superAdmin: false });
    expect(JSON.stringify(log.after)).not.toMatch(/"(nid|salary|gross|net|phone|address)"\s*:/);
    expect((await err(reverseSheet(adminB.auth, id, { reason: "again" }, meta))).code).toBe("BUSINESS_RULE");
    const again = await gen("2025-07");
    expect(again).not.toBe(id);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("makers (S7, OD-2), rejection and resubmission", () => {
  it("past submitters and a no-change recalculator stay makers; the old request stays REJECTED", async () => {
    const id = await gen("2025-08", maker1);
    const line = (await getSheet(id)).lines[0];
    await editLine(maker2.auth, id, line.id, { components: [{ name: "Bonus", type: "ALLOWANCE", amount: "100" }] }, meta);
    const first = await submitSheet(adminB.auth, id, meta);
    expect((await err(approveReq(first.approvalId, accountant, "REJECTED"))).code).toBe("VALIDATION_ERROR"); // note required
    await approveReq(first.approvalId, accountant, "REJECTED", "Check the bonus");
    expect(await sheet(id)).toMatchObject({ status: "DRAFT", approvalId: null, submittedById: null });
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: first.approvalId } })).status).toBe("REJECTED");
    const preview = await recalculateSheet(admin.auth, id, {}, meta);
    expect(preview).toMatchObject({ applied: false, added: [], removed: [], changed: [] });
    expect((await prisma.salarySheetEditor.findMany({ where: { sheetId: id } })).map((e) => e.userId)).not.toContain(admin.user.id); // a preview changes nothing
    await recalculateSheet(admin.auth, id, { confirm: true }, meta);
    const second = await submitSheet(maker2.auth, id, meta);
    expect(second.approvalId).not.toBe(first.approvalId);
    expect((await err(approveReq(first.approvalId, accountant))).code).toMatch(/BUSINESS_RULE|CONFLICT/);
    const editors = new Set((await prisma.salarySheetEditor.findMany({ where: { sheetId: id } })).map((e) => e.userId));
    for (const u of [maker1, maker2, adminB, admin]) expect(editors.has(u.user.id) || (await sheet(id)).createdById === u.user.id).toBe(true);
    for (const u of [adminB, admin]) {
      const e = await err(approveReq(second.approvalId, u));
      expect(e.code).toBe("FORBIDDEN");
    }
    expect((await getSheet(id, adminB.auth)).blockers.map((b) => b.code)).toEqual(["MAKER"]);
    expect((await getSheet(id, adminC.auth)).blockers.map((b) => b.code)).toEqual(["OWN_LINE"]);
    await approveReq(second.approvalId, accountant);
    expect((await sheet(id)).status).toBe("POSTED");
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("stale and incomplete drafts (OD-3), zero lines (OD-4) and concurrency", () => {
  it("submit refuses a stale draft and a draft missing an eligible employee; recalculate fixes both and keeps one-time components", async () => {
    const id = await gen("2025-09");
    const l1 = (await getSheet(id)).lines.find((l) => l.code === "S6C-1")!;
    await editLine(maker1.auth, id, l1.id, { components: [{ name: "Night shift", type: "ALLOWANCE", amount: "700" }] }, meta);
    await createStructure(maker1.auth, { employeeId: E.e1, effectiveFrom: "2025-09-01", gross: "32000" }, meta);
    expect((await err(submitSheet(maker1.auth, id, meta))).details).toMatchObject({ code: "SHEET_STALE" });
    const e6 = await employee("S6C-6", "2025-09-15");
    await createStructure(maker1.auth, { employeeId: e6, effectiveFrom: "2025-09-01", gross: "15000" }, meta);
    const r = await recalculateSheet(maker1.auth, id, { confirm: false }, meta);
    expect(r.added.map((x) => x.code)).toEqual(["S6C-6"]);
    expect(r.changed.map((x) => x.code)).toEqual(["S6C-1"]);
    // Add the missing employee only through recalculation: before it, submit is refused as incomplete.
    expect(await prisma.salarySheetLine.count({ where: { sheetId: id, employeeId: e6 } })).toBe(0);
    await recalculateSheet(maker1.auth, id, { confirm: true }, meta);
    const s = await getSheet(id);
    expect(s.lines.find((l) => l.code === "S6C-1")).toMatchObject({ gross: "32000", allowances: "700", deductions: "0", net: "32700" }); // the new structure has no recurring components
    expect(s.lines.map((l) => l.code)).toContain("S6C-6");
    expect(s.stale).toBeNull();
    await submitSheet(maker1.auth, id, meta);
  });

  it("OD-3: a sheet missing an eligible employee with a structure is refused at submission", async () => {
    const id = await gen("2025-10");
    const e7 = await employee("S6C-7", "2025-01-01");
    await createStructure(maker1.auth, { employeeId: e7, effectiveFrom: "2025-10-01", gross: "9000" }, meta);
    expect((await err(submitSheet(maker1.auth, id, meta))).details).toMatchObject({ code: "SHEET_INCOMPLETE" });
    expect((await sheet(id)).status).toBe("DRAFT");
    await recalculateSheet(maker1.auth, id, { confirm: true }, meta);
    // OD-4: zero every line; an all-zero sheet is refused, one net-0 line among paid lines posts nothing for it.
    const lines = (await getSheet(id)).lines;
    for (const l of lines) await editLine(maker1.auth, id, l.id, { components: [{ name: "Unpaid leave", type: "DEDUCTION", amount: String(Number(l.gross) + Number(l.allowances) - Number(l.deductions) + Number(l.components.filter((c) => !c.recurring && c.type === "DEDUCTION").reduce((a, c) => a + Number(c.amount), 0))) }] }, meta);
    expect((await getSheet(id)).lines.every((l) => Number(l.net) === 0)).toBe(true);
    expect((await err(submitSheet(maker1.auth, id, meta))).details).toMatchObject({ code: "SHEET_ALL_ZERO" });
    const keep = lines.find((l) => l.code === "S6C-2")!;
    await editLine(maker1.auth, id, keep.id, { components: [] }, meta);
    const { approvalId } = await submitSheet(maker1.auth, id, meta);
    await approveReq(approvalId, accountant);
    const je = await prisma.journalEntry.findFirstOrThrow({ where: { source: "SALARY", sourceId: id }, include: { lines: true } });
    expect(je.lines.length).toBe(2);
    expect(je.lines.every((l) => l.employeeId === E.e2)).toBe(true);
  });

  it("two parallel generations for one month create exactly one sheet", async () => {
    const results = await Promise.allSettled([generateSheet(maker1.auth, { month: "2026-02" }, meta), generateSheet(maker2.auth, { month: "2026-02" }, meta)]);
    expect(results.filter((r) => r.status === "fulfilled").length).toBe(1);
    expect(((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason as { code: string }).code).toBe("CONFLICT");
    expect(await prisma.salarySheet.count({ where: { month: d("2026-02-01") } })).toBe(1);
  });

  it("OD-3 at approval: an employee who becomes eligible with a structure after submission blocks the approval", async () => {
    const { id, approvalId } = await submitted("2026-06");
    // Eligible in Jun 2026 only, so no other month of this file changes.
    const e9 = await employee("S6C-9", "2026-06-01", "INACTIVE", "2026-06-30");
    await createStructure(maker1.auth, { employeeId: e9, effectiveFrom: "2026-06-01", gross: "8000" }, meta);
    expect((await getSheet(id, accountant.auth)).blockers.map((b) => b.code)).toEqual(["SHEET_INCOMPLETE"]);
    const before = await prisma.journalEntry.count();
    const e = await err(approveReq(approvalId, accountant));
    expect(e.code).toBe("BUSINESS_RULE");
    expect(e.details).toMatchObject({ code: "SHEET_INCOMPLETE" });
    expect(e.message).not.toMatch(/8000|8,000/); // no amounts in the refusal
    expect((await sheet(id)).status).toBe("SUBMITTED");
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })).status).toBe("PENDING");
    expect(await prisma.journalEntry.count()).toBe(before);
    expect(await prisma.auditLog.count({ where: { entityId: id, action: "APPROVE_REFUSED" } })).toBe(1);
    // The supported way on: reject, recalculate (the maker), submit again, approve.
    await approveReq(approvalId, accountant, "REJECTED", "Missing S6C-9");
    await recalculateSheet(maker1.auth, id, { confirm: true }, meta);
    const again = await submitSheet(maker1.auth, id, meta);
    await approveReq(again.approvalId, accountant);
    expect((await sheet(id)).status).toBe("POSTED");
    const je = await prisma.journalEntry.findFirstOrThrow({ where: { source: "SALARY", sourceId: id }, include: { lines: true } });
    expect(je.lines.some((l) => l.employeeId === e9)).toBe(true);
  });

  it("recalculation removes a line whose employee left before the month, records the editor and refreshes the version", async () => {
    const e10 = await employee("S6C-10", "2025-01-01");
    await createStructure(maker1.auth, { employeeId: e10, effectiveFrom: "2026-07-01", gross: "7000" }, meta);
    const id = await gen("2026-07", maker1);
    const v0 = await getSheet(id, maker2.auth);
    const line = v0.lines.find((l) => l.code === "S6C-1")!;
    expect(v0.lines.map((l) => l.code)).toContain("S6C-10");
    await prisma.employee.update({ where: { id: e10 }, data: { status: "INACTIVE", exitDate: d("2026-06-30") } }); // so no later month includes S6C-10
    const r = await recalculateSheet(maker2.auth, id, { confirm: true }, meta);
    expect(r.removed.map((x) => x.code)).toEqual(["S6C-10"]);
    const v1 = await getSheet(id, maker2.auth);
    expect(v1.lines.map((l) => l.code)).not.toContain("S6C-10");
    expect(v1.calculatedAt).not.toBe(v0.calculatedAt);
    expect(await prisma.salarySheetEditor.count({ where: { sheetId: id, userId: maker2.user.id } })).toBe(1);
    // The same user recalculates again with no change: the version still moves on (it was the defect: a stale form
    // opened before the recalculation could save over it).
    await recalculateSheet(maker2.auth, id, { confirm: true }, meta);
    const v2 = await getSheet(id, maker2.auth);
    expect(v2.calculatedAt).not.toBe(v1.calculatedAt);
    const stale = await err(editLine(maker2.auth, id, line.id, { components: [], expectedCalculatedAt: v1.calculatedAt }, meta));
    expect(stale.code).toBe("CONFLICT");
    await editLine(maker2.auth, id, line.id, { components: [], expectedCalculatedAt: v2.calculatedAt }, meta);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("P7: the month must have ended (real clock: Dec 2026 is open)", () => {
  it("approving the current month is refused with the date; nothing is recorded", async () => {
    const { id, approvalId } = await submitted("2026-12");
    const e = await err(approveReq(approvalId, accountant));
    expect(e.code).toBe("BUSINESS_RULE");
    expect(e.message).toBe("Salary for Dec 2026 can be approved from 01-01-2027.");
    expect((await sheet(id)).status).toBe("SUBMITTED");
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })).status).toBe("PENDING");
    expect(await prisma.journalEntry.count({ where: { source: "SALARY", sourceId: id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { entityId: id, action: "APPROVE_REFUSED" } })).toBe(1);
    expect((await getSheet(id, accountant.auth)).blockers.map((b) => b.code)).toEqual(["MONTH_OPEN"]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("reversal by request above the threshold (P1, O1, OD-1) and P3", () => {
  it("requests above the threshold; requester and own-line users may not approve; the original poster may (O1)", async () => {
    const { id } = await posted("2025-11", accountant);
    await setThreshold("1000");
    const r = await reverseSheet(adminB.auth, id, { reason: "Posted twice" }, meta);
    expect(r.status).toBe("PENDING_APPROVAL");
    const reqId = (r as { approvalId: string }).approvalId;
    const req = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: reqId } });
    expect(req).toMatchObject({ type: "SALARY_SHEET_REVERSAL", entity: "SalarySheetReversal", entityId: id });
    expect((await err(reverseSheet(adminB.auth, id, { reason: "again" }, meta))).code).toBe("BUSINESS_RULE"); // one pending
    expect((await err(approveReq(reqId, adminB))).code).toMatch(/FORBIDDEN|BUSINESS_RULE/); // requester
    expect((await err(approveReq(reqId, adminC))).code).toBe("FORBIDDEN"); // OD-1
    expect((await sheet(id)).status).toBe("POSTED");
    // OD-1 in direct SQL: the approval trigger refuses a decision by an own-line user.
    const sql = await err(withTx((tx) => tx.$executeRawUnsafe(`UPDATE "approval_requests" SET "status" = 'APPROVED', "decidedById" = '${adminC.user.id}', "decidedAt" = now() WHERE "id" = '${reqId}'`)));
    expect(sql.message).toMatch(/DMS_SALARY_OWN_LINE|own salary/);
    await approveReq(reqId, accountant); // O1: the original poster approves another user's request
    expect((await sheet(id)).status).toBe("REVERSED");
    expect((await prisma.salarySheetReversal.findUniqueOrThrow({ where: { sheetId: id } })).approvalId).toBe(reqId);
    await setThreshold("100000");
  });

  it("OD-1 does not stop an own-line user from asking for a reversal above the threshold; another user approves it", async () => {
    const { id } = await posted("2026-05", accountant);
    await setThreshold("1000");
    try {
      const r = await reverseSheet(adminC.auth, id, { reason: "Wrong month" }, meta);
      expect(r.status).toBe("PENDING_APPROVAL");
      const reqId = (r as { approvalId: string }).approvalId;
      expect((await err(approveReq(reqId, adminC))).code).toMatch(/FORBIDDEN|BUSINESS_RULE/); // requester and own line
      expect((await sheet(id)).status).toBe("POSTED");
      await approveReq(reqId, adminB);
      expect((await sheet(id)).status).toBe("REVERSED");
      expect((await prisma.salarySheetReversal.findUniqueOrThrow({ where: { sheetId: id } })).createdById).toBe(adminB.user.id);
    } finally {
      await setThreshold("100000");
    }
  });

  it("OD-40: nobody is added to a sheet's editors past the application, not even with a chosen acting user", async () => {
    const posted = await prisma.salarySheet.findFirstOrThrow({ where: { status: "POSTED" } });
    const add = (sheetId: string, userId: string) => `INSERT INTO "salary_sheet_editors" ("id", "sheetId", "userId") VALUES ('forged', '${sheetId}', '${userId}')`;
    const before = await prisma.salarySheetEditor.findMany({ orderBy: { id: "asc" } });
    // Plain SQL: the insert, the function that records an editor, and the last edit time.
    await expect(prisma.$executeRawUnsafe(add(posted.id, posted.approvedById!))).rejects.toThrow(/DMS_APP_ONLY/);
    await expect(prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('dms.actor', ${accountant.user.id}, true)`;
      await tx.$queryRaw`SELECT dms_record_salary_editor(${posted.id})::text`;
    })).rejects.toThrow(/DMS_APP_ONLY/);
    await expect(prisma.$executeRawUnsafe(`UPDATE "salary_sheet_editors" SET "lastEditAt" = now()`)).rejects.toThrow(/DMS_APP_ONLY/);
    // With the application's key: only the acting user, and only while the sheet is a draft.
    await expect(withTx((tx) => tx.$executeRawUnsafe(add(posted.id, posted.approvedById!)))).rejects.toThrow(/DMS_SALARY_INVALID/);
    await expect(withTx(async (tx) => {
      await tx.$queryRaw`SELECT set_config('dms.actor', ${accountant.user.id}, true)`;
      await tx.$queryRaw`SELECT dms_record_salary_editor(${posted.id})::text`;
    })).rejects.toThrow(/DMS_SALARY_INVALID/);
    expect(await prisma.salarySheetEditor.findMany({ orderBy: { id: "asc" } })).toEqual(before);
  });

  it("OD-1 in direct SQL: a reversal row written for an own-line user is refused", async () => {
    const { id } = await posted("2025-12", accountant);
    const e = await err(withTx(async (tx) => {
      const s = await tx.salarySheet.findUniqueOrThrow({ where: { id } });
      const je = await reverseJournal(tx, s.journalEntryId!, { date: "2025-12-31", reason: "x", userId: adminC.user.id });
      await tx.salarySheetReversal.create({ data: { reversalNo: "SAR-6C-SQL", sheetId: id, reason: "x", date: d("2025-12-31"), createdById: adminC.user.id, journalEntryId: je.id } });
      await tx.salarySheet.update({ where: { id }, data: { status: "REVERSED" } });
    }));
    expect(e.message).toMatch(/DMS_SALARY_OWN_LINE/);
    expect((await sheet(id)).status).toBe("POSTED");
  });

  it("P3: a sheet that has had a payment is never reversed as a whole", async () => {
    const { id } = await posted("2026-01", accountant);
    const line = await prisma.salarySheetLine.findFirstOrThrow({ where: { sheetId: id, employeeId: E.e2 } });
    await payFixture(line.id, "1000");
    const e = await err(reverseSheet(adminB.auth, id, { reason: "Wrong" }, meta));
    expect(e.message).toBe("This sheet has had a payment, so it cannot be reversed as a whole. Correct it with an adjustment in a later month.");
    expect((await sheet(id)).status).toBe("POSTED");
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("privacy of every salary endpoint", () => {
  it("users without salary:VIEW get 403 everywhere", async () => {
    const any = await prisma.salarySheet.findFirstOrThrow();
    const anyLine = await prisma.salarySheetLine.findFirstOrThrow({ where: { sheetId: any.id } });
    const p = { id: any.id, lineId: anyLine.id };
    for (const who of [manager, salesManager, dataEntry, noSalary]) {
      const st = [
        await call(structuresGet, "/api/v1/salary-structures", who),
        await call(structuresPost, "/api/v1/salary-structures", who, { method: "POST", body: {}, idempotencyKey: `p1-${who.user.id}` }),
        await call(structurePatch, `/api/v1/salary-structures/${S.e1}`, who, { method: "PATCH", body: {}, params: { id: S.e1 }, idempotencyKey: `p2-${who.user.id}` }),
        await call(sheetsGet, "/api/v1/salary-sheets", who),
        await call(sheetsPost, "/api/v1/salary-sheets", who, { method: "POST", body: { month: "2026-03" }, idempotencyKey: `p3-${who.user.id}` }),
        await call(sheetGet, `/api/v1/salary-sheets/${any.id}`, who, { params: p }),
        await call(linePatch, `/api/v1/salary-sheets/${any.id}/lines/${anyLine.id}`, who, { method: "PATCH", body: {}, params: p, idempotencyKey: `p4-${who.user.id}` }),
        await call(recalcPost, `/api/v1/salary-sheets/${any.id}/recalculate`, who, { method: "POST", body: {}, params: p, idempotencyKey: `p5-${who.user.id}` }),
        await call(submitPost, `/api/v1/salary-sheets/${any.id}/submit`, who, { method: "POST", body: {}, params: p, idempotencyKey: `p6-${who.user.id}` }),
        await call(reversePost, `/api/v1/salary-sheets/${any.id}/reverse`, who, { method: "POST", body: { reason: "x" }, params: p, idempotencyKey: `p7-${who.user.id}` }),
        await call(salaryApprovalsGet, "/api/v1/salary/approvals", who),
      ].map((r) => r.status);
      expect(st).toEqual(Array(11).fill(403));
    }
    expect(await prisma.salarySheet.count({ where: { month: d("2026-03-01") } })).toBe(0);
  });

  it("the salary approvals list shows salary requests to salary:VIEW holders only", async () => {
    const r = await call(salaryApprovalsGet, "/api/v1/salary/approvals", accountant);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const rows = (r.json.data as { rows: { type: string }[] }).rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((x) => x.type.startsWith("SALARY_"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("concurrent decisions and reversals (rows 28, 36)", () => {
  it("two parallel approvals post one journal; two parallel reversals make one reversal", async () => {
    const { id, approvalId } = await submitted("2026-04");
    const ap = await Promise.allSettled([approveReq(approvalId, accountant), approveReq(approvalId, adminB)]);
    expect(ap.filter((r) => r.status === "fulfilled").length).toBe(1);
    expect(await prisma.journalEntry.count({ where: { source: "SALARY", sourceId: id } })).toBe(1);
    expect((await sheet(id)).status).toBe("POSTED");
    const poster = (await sheet(id)).approvedById;
    const reversers = [admin, adminB, accountant].filter((u) => u.user.id !== poster).slice(0, 2);
    const rv = await Promise.allSettled(reversers.map((u) => reverseSheet(u.auth, id, { reason: "Parallel test" }, meta)));
    expect(rv.filter((r) => r.status === "fulfilled").length).toBe(1);
    expect(await prisma.salarySheetReversal.count({ where: { sheetId: id } })).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("period lock, closed year and db:verify", () => {
  it("lock → approval refused (service and database) → unlock through the workflow → posts exactly once", async () => {
    const { id, approvalId } = await submitted("2026-03");
    const fy = await prisma.financialYear.findFirstOrThrow({ where: { name: "FY 2025-26 (6c test)" } });
    // Lock through the sheet's last day with the existing workflow (accounting:APPROVE). A SUBMITTED salary sheet is
    // not a period blocker (plan §11: approvers reject a sheet that can no longer post).
    await lockPeriod(accountant.auth, fy.id, { lockedThrough: "2026-03-31" }, meta);
    const journals = await prisma.journalEntry.count();
    const e = await err(approveReq(approvalId, accountant));
    expect(e.code).toMatch(/PERIOD_CLOSED|BUSINESS_RULE/);
    expect(e.message).toMatch(/locked through 31-03-2026/);
    expect((await sheet(id)).status).toBe("SUBMITTED");
    expect((await sheet(id)).journalEntryId).toBeNull();
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })).status).toBe("PENDING");
    expect(await prisma.journalEntry.count({ where: { source: "SALARY", sourceId: id } })).toBe(0);
    expect(await prisma.journalEntry.count()).toBe(journals);
    expect(await prisma.auditLog.count({ where: { entityId: id, action: "APPROVE_REFUSED" } })).toBe(1);
    // Database: a salary journal written straight into the locked period, and the sheet marked POSTED by hand.
    const raw = await err(prisma.journalEntry.create({ data: { entryNo: "RAW-6C-LOCK", date: d("2026-03-31"), financialYearId: fy.id, source: "SALARY", sourceId: id, narration: "raw", totalDebit: "1", totalCredit: "1", createdById: accountant.user.id } }));
    expect(raw.message).toMatch(/DMS_PERIOD_LOCKED/);
    const hand = await err(withTx((tx) => tx.salarySheet.update({ where: { id }, data: { status: "POSTED", approvedById: accountant.user.id } })));
    expect(hand.message).toMatch(/DMS_/);
    expect((await sheet(id)).status).toBe("SUBMITTED");

    // Unlock through the existing workflow: an Admin asks, another Admin / Super Admin approves.
    const u = await requestUnlock(adminB.auth, fy.id, { lockedThrough: null, reason: "Post the March salary sheet" }, meta);
    await decide(admin.auth, u.approvalId, "APPROVED", "Agreed", meta);
    expect((await prisma.financialYear.findUniqueOrThrow({ where: { id: fy.id } })).lockedThrough).toBeNull();

    await approveReq(approvalId, accountant);
    expect((await sheet(id)).status).toBe("POSTED");
    expect(await prisma.journalEntry.count({ where: { source: "SALARY", sourceId: id } })).toBe(1);
    const je = await prisma.journalEntry.findFirstOrThrow({ where: { source: "SALARY", sourceId: id } });
    expect(dbDate(je.date)).toBe("2026-03-31");
    // A retry, by the same or another approver, changes nothing.
    expect((await err(approveReq(approvalId, accountant))).code).toMatch(/BUSINESS_RULE|CONFLICT/);
    expect((await err(approveReq(approvalId, adminB))).code).toMatch(/BUSINESS_RULE|CONFLICT/);
    expect(await prisma.journalEntry.count({ where: { source: "SALARY", sourceId: id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityId: id, action: "POST" } })).toBe(1);
  });

  it("a closed financial year: approval refused, nothing recorded; the year is never reopened; rejecting is the way on", async () => {
    // A test-only earlier year, closed through the existing workflow (lock to its end, request, independent approval).
    const fy24 = await prisma.financialYear.create({ data: { name: "FY 2024-25 (6c test)", startDate: d("2024-07-01"), endDate: d("2025-06-30") } });
    const e8 = await employee("S6C-8", "2025-01-01", "INACTIVE", "2025-06-30"); // May and Jun 2025 only
    await createStructure(maker1.auth, { employeeId: e8, effectiveFrom: "2025-05-01", gross: "6000" }, meta);
    await posted("2025-05"); // the year's activity, so its close writes the closing entry (see Phase 4 note in DEVELOPMENT.md)
    const { id, approvalId } = await submitted("2025-06");
    await lockPeriod(accountant.auth, fy24.id, { lockedThrough: "2025-06-30" }, meta);
    const c = await requestClose(adminB.auth, fy24.id, { reason: "Year end (test)" }, meta);
    await decide(admin.auth, c.approvalId, "APPROVED", "Closed", meta);
    expect((await prisma.financialYear.findUniqueOrThrow({ where: { id: fy24.id } })).isClosed).toBe(true);

    const journals = await prisma.journalEntry.count();
    const reversals = await prisma.salarySheetReversal.count();
    const e = await err(approveReq(approvalId, accountant));
    expect(e.code).toMatch(/PERIOD_CLOSED|BUSINESS_RULE/);
    expect(e.message).toMatch(/closed|locked/);
    expect((await sheet(id)).status).toBe("SUBMITTED");
    expect((await sheet(id)).journalEntryId).toBeNull();
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })).status).toBe("PENDING");
    expect(await prisma.journalEntry.count()).toBe(journals);
    expect(await prisma.salarySheetReversal.count()).toBe(reversals);
    expect(await prisma.auditLog.count({ where: { entityId: id, action: "APPROVE_REFUSED" } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityId: id, action: "POST" } })).toBe(0);
    // Database: no journal into the closed year.
    const raw = await err(prisma.journalEntry.create({ data: { entryNo: "RAW-6C-CLOSED", date: d("2025-06-30"), financialYearId: fy24.id, source: "SALARY", sourceId: id, narration: "raw", totalDebit: "1", totalCredit: "1", createdById: accountant.user.id } }));
    expect(raw.message).toMatch(/DMS_PERIOD_LOCKED|DMS_FY_CLOSED/);

    // Reopening is not supported (Phase 4): neither through the unlock workflow nor in the database.
    expect((await err(requestUnlock(adminB.auth, fy24.id, { lockedThrough: null, reason: "Reopen" }, meta))).message).toMatch(/closed and can never be reopened/);
    expect((await err(prisma.financialYear.update({ where: { id: fy24.id }, data: { isClosed: false } }))).message).toMatch(/DMS_FY_CLOSED_FINAL/);
    // The supported way on: the approver rejects the sheet back to draft (plan §11).
    await approveReq(approvalId, accountant, "REJECTED", "The year is closed");
    expect((await sheet(id)).status).toBe("DRAFT");
    expect(await prisma.journalEntry.count({ where: { source: "SALARY", sourceId: id } })).toBe(0);
  });

  it("db:verify's merged sheet-reversal check reports OD-1 (a) and (b) written past the triggers", async () => {
    const CHECK = "Salary sheet reversals: mirror journal, sheet reversed, never after a payment; above the limit approved by a second person; direct ones not by the sheet's approver; never reversed or approved by a user on the sheet (OD-1)";
    const report = async () => (await runChecks(url)).find((r) => r.name === CHECK)!;
    const tamper = (table: string, sql: string) => ownerDb.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
      await tx.$executeRawUnsafe(sql);
      await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
    });
    expect((await report()).ok).toBe(true);
    // (a) a direct reversal whose writer is a user on the sheet (adminC's employee E5 is on every sheet).
    const direct = await prisma.salarySheetReversal.findFirstOrThrow({ where: { approvalId: null } });
    // Step 10c: a reversal document is never changed or deleted.
    for (const sql of [`DELETE FROM "salary_sheet_reversals"`, `UPDATE "salary_sheet_reversals" SET "reason" = 'changed'`, `UPDATE "salary_sheet_reversals" SET "date" = "date" + 1`]) {
      await expect(ownerDb.$executeRawUnsafe(`${sql} WHERE "id" = '${direct.id}'`), sql).rejects.toThrow(/DMS_IMMUTABLE/);
    }
    await tamper("salary_sheet_reversals", `UPDATE "salary_sheet_reversals" SET "createdById" = '${adminC.user.id}' WHERE "id" = '${direct.id}'`);
    try {
      const r = await report();
      expect(r.ok).toBe(false);
      expect(r.problems.join(" | ")).toContain(`${direct.reversalNo}`);
      expect(r.problems.join(" | ")).toMatch(/reversed by a user on the sheet \(S10b, OD-1\)/);
    } finally {
      await tamper("salary_sheet_reversals", `UPDATE "salary_sheet_reversals" SET "createdById" = '${direct.createdById}' WHERE "id" = '${direct.id}'`);
    }
    // (b) a reversal request approved by a user on the sheet.
    const byRequest = await prisma.salarySheetReversal.findFirstOrThrow({ where: { approvalId: { not: null } } });
    const req = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: byRequest.approvalId! } });
    await tamper("approval_requests", `UPDATE "approval_requests" SET "decidedById" = '${adminC.user.id}' WHERE "id" = '${req.id}'`);
    try {
      const r = await report();
      expect(r.ok).toBe(false);
      expect(r.problems.join(" | ")).toMatch(/approved by a user on the sheet \(S10b, OD-1\)/);
    } finally {
      await tamper("approval_requests", `UPDATE "approval_requests" SET "decidedById" = '${req.decidedById}' WHERE "id" = '${req.id}'`);
    }
    expect((await report()).ok).toBe(true);
  });

  it("db:verify passes after the whole workflow, including the OD-1 rule", async () => {
    const results = await runChecks(url);
    const failed = results.filter((r) => !r.ok);
    expect(failed).toEqual([]);
    expect(results.find((r) => r.name.includes("OD-1"))).toBeTruthy();
  });
});
