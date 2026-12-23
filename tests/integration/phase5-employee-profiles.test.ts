/**
 * Phase 5 Step 6b (docs/PHASE5_STEP6_PLAN.md §4.1, §8.1, §8.2, §11; Option A): employee profiles and P2 — an employee
 * is made inactive only with an exit date, enforced by the services, the API and the database (migration
 * 20261220001000). Employees already inactive without an exit date when that migration ran are kept exactly as they
 * were (Q2) and listed once in employee_p2_legacy_inactive. No NID and no salary on a profile (S13, B2).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ownerDb, ownerTx } from "../owner-db";
import { createEmployee, employeeHistory, getEmployee, setEmployeeUser, updateEmployee } from "@/server/modules/staff/service";
import { createRep, getRep, updateRep } from "@/server/modules/sr/service";
import { runChecks } from "../../scripts/verify-ledgers";
import { toAppError } from "@/server/http/handler";
import { freshDb, meta, superAdmin, userWithRole } from "../helpers";
import { call } from "../http";
import { GET as employeesGet, POST as employeesPost } from "@/app/api/v1/employees/route";
import { GET as employeeGet, PATCH as employeePatch } from "@/app/api/v1/employees/[id]/route";
import { PUT as employeeUserPut } from "@/app/api/v1/employees/[id]/user/route";

type Who = Awaited<ReturnType<typeof userWithRole>>;
let admin: Who; // Super Admin
let manager: Who; // staff: VIEW, CREATE, EDIT
let viewer: Who; // staff: VIEW only (Accountant)

const fail = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as Error).message; } throw new Error("expected a refusal"); };
const fieldErrors = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as { details?: { fieldErrors?: Record<string, string[]> } }).details?.fieldErrors ?? {}; } throw new Error("expected a refusal"); };
const sqlFail = (sql: string) => fail(ownerDb.$executeRawUnsafe(sql));
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const url = process.env.DATABASE_URL!;

const profile = (extra: Record<string, unknown> = {}) => ({ name: "Rina Akter", designation: "Store Keeper", department: "Warehouse", mobile: "01711000001", joinDate: "2026-01-10", ...extra });
const emp = (extra: Record<string, unknown> = {}) => createEmployee(manager.auth, profile(extra), meta);
/** A full-profile edit from the current state (the API replaces the profile). */
async function edit(id: string, patch: Record<string, unknown>, by: Who = manager) {
  const e = await getEmployee(id);
  return updateEmployee(by.auth, id, {
    name: e.name, designation: e.designation, department: e.department, mobile: e.mobile, email: e.email, address: e.address,
    joinDate: e.joinDate, exitDate: e.exitDate, status: e.status, expectedUpdatedAt: e.version, ...patch,
  }, meta);
}
/** A row as one from before migration 20261220001000 would be: inactive without an exit date (test database only). */
async function legacyInactive(id: string, listed: boolean) {
  await ownerTx(async (tx) => {
    await tx.$executeRawUnsafe(`ALTER TABLE "employees" DISABLE TRIGGER "employees_guard"`);
    await tx.$executeRawUnsafe(`UPDATE "employees" SET "status" = 'INACTIVE', "exitDate" = NULL WHERE "id" = '${id}'`);
    await tx.$executeRawUnsafe(`ALTER TABLE "employees" ENABLE TRIGGER "employees_guard"`);
    if (listed) {
      await tx.$executeRawUnsafe(`ALTER TABLE "employee_p2_legacy_inactive" DISABLE TRIGGER "employee_p2_legacy_inactive_guard"`);
      await tx.$executeRawUnsafe(`INSERT INTO "employee_p2_legacy_inactive" ("employeeId") VALUES ('${id}')`);
      await tx.$executeRawUnsafe(`ALTER TABLE "employee_p2_legacy_inactive" ENABLE TRIGGER "employee_p2_legacy_inactive_guard"`);
    }
  });
}
const p2Check = async () => (await runChecks(url)).find((r) => r.name.includes("(P2)"))!;

beforeAll(async () => {
  await freshDb();
  admin = await superAdmin();
  manager = await userWithRole("MANAGER");
  viewer = await userWithRole("ACCOUNTANT");
});

describe("P2 in the employee service", () => {
  it("creating an inactive employee without an exit date is refused; with one it is created", async () => {
    expect(await fieldErrors(emp({ status: "INACTIVE" }))).toEqual({ exitDate: ["Set the exit date before making this employee inactive."] });
    expect(await fieldErrors(emp({ status: "INACTIVE", exitDate: "2026-01-01" }))).toEqual({ exitDate: ["The exit date cannot be before the join date"] });
    expect(await prisma.employee.count()).toBe(0);
    const e = await emp({ mobile: "01711000002", status: "INACTIVE", exitDate: "2026-06-30", reason: "Former employee entered for the record" });
    expect(e).toMatchObject({ status: "INACTIVE", exitDate: "2026-06-30", code: "EMP00001" });
    const row = await prisma.employee.findUniqueOrThrow({ where: { id: e.id }, select: { createdById: true, updatedById: true } });
    expect(row).toEqual({ createdById: manager.user.id, updatedById: manager.user.id });
  });

  it("a new deactivation needs the exit date and a reason; with both it succeeds and is audited", async () => {
    const e = await emp({ mobile: "01711000003" });
    expect(await fieldErrors(edit(e.id, { status: "INACTIVE", reason: "Resigned" }))).toEqual({ exitDate: ["Set the exit date before making this employee inactive."] });
    expect(await fieldErrors(edit(e.id, { status: "INACTIVE", exitDate: "2026-11-30" }))).toEqual({ reason: ["Give a reason for making this employee inactive"] });
    expect((await getEmployee(e.id)).status).toBe("ACTIVE");
    const off = await edit(e.id, { status: "INACTIVE", exitDate: "2026-11-30", reason: "Resigned" });
    expect(off).toMatchObject({ status: "INACTIVE", exitDate: "2026-11-30" });
    const log = await prisma.auditLog.findFirstOrThrow({ where: { entity: "Employee", entityId: e.id, action: "DEACTIVATE" } });
    expect(log.after).toMatchObject({ status: "INACTIVE", exitDate: "2026-11-30", reason: "Resigned" });
    expect(log.before).toMatchObject({ status: "ACTIVE", exitDate: null });
    // An inactive employee's exit date is not cleared (service and database).
    expect(await fieldErrors(edit(e.id, { exitDate: null }))).toEqual({ exitDate: ["Set the exit date before making this employee inactive."] });
    // Reactivation keeps the exit date; once active it may be cleared.
    expect(await edit(e.id, { status: "ACTIVE" })).toMatchObject({ status: "ACTIVE", exitDate: "2026-11-30" });
    expect(await edit(e.id, { exitDate: null })).toMatchObject({ status: "ACTIVE", exitDate: null });
    expect((await employeeHistory(e.id)).map((h) => h.action)).toEqual(["UPDATE", "ACTIVATE", "DEACTIVATE", "CREATE"]);
  });

  it("an edit made from a stale version is refused", async () => {
    const e = await emp({ mobile: "01711000004" });
    await edit(e.id, { department: "Sales Office" });
    expect(await fail(updateEmployee(manager.auth, e.id, { ...profile({ mobile: "01711000004" }), expectedUpdatedAt: e.version }, meta))).toMatch(/changed by someone else/);
  });
});

describe("P2 in the database (DMS_EMPLOYEE_EXIT_DATE_REQUIRED)", () => {
  it("refuses an inactive insert and a deactivation without an exit date, and clearing an inactive employee's exit date", async () => {
    expect(await sqlFail(`INSERT INTO "employees" ("id","code","name","status","updatedAt") VALUES ('p2-x','P2-X','Direct','INACTIVE',now())`)).toMatch(/DMS_EMPLOYEE_EXIT_DATE_REQUIRED/);
    await prisma.$executeRawUnsafe(`INSERT INTO "employees" ("id","code","name","status","exitDate","updatedAt") VALUES ('p2-y','P2-Y','Direct','INACTIVE','2026-10-31',now())`);
    await prisma.$executeRawUnsafe(`INSERT INTO "employees" ("id","code","name","status","updatedAt") VALUES ('p2-z','P2-Z','Direct','ACTIVE',now())`);
    expect(await sqlFail(`UPDATE "employees" SET "status" = 'INACTIVE' WHERE "id" = 'p2-z'`)).toMatch(/DMS_EMPLOYEE_EXIT_DATE_REQUIRED/);
    await expect(prisma.employee.update({ where: { id: "p2-z" }, data: { status: "INACTIVE" } })).rejects.toThrow(/DMS_EMPLOYEE_EXIT_DATE_REQUIRED/);
    await prisma.$executeRawUnsafe(`UPDATE "employees" SET "status" = 'INACTIVE', "exitDate" = '2026-12-01' WHERE "id" = 'p2-z'`);
    expect(await sqlFail(`UPDATE "employees" SET "exitDate" = NULL WHERE "id" = 'p2-y'`)).toMatch(/DMS_EMPLOYEE_EXIT_DATE_REQUIRED/);
    expect(await sqlFail(`UPDATE "employees" SET "exitDate" = '2025-01-01', "joinDate" = '2026-01-01' WHERE "id" = 'p2-y'`)).toMatch(/employees_exit_after_join/);
    // The S13 rules are kept: no delete, no legacy value.
    expect(await sqlFail(`DELETE FROM "employees" WHERE "id" = 'p2-y'`)).toMatch(/DMS_EMPLOYEE_IMMUTABLE/);
    expect(await sqlFail(`UPDATE "employees" SET "nid" = 'X' WHERE "id" = 'p2-y'`)).toMatch(/DMS_EMPLOYEE_LEGACY_FIELD/);
  });
});

describe("legacy inactive rows (Q2): kept exactly as they are", () => {
  it("other fields can still change; no exit date is inferred; the legacy list never changes; db:verify tells them apart", async () => {
    const listed = await emp({ name: "Old Hand", mobile: "01711000010" });
    await legacyInactive(listed.id, true);
    const before = await prisma.employee.findUniqueOrThrow({ where: { id: listed.id }, select: { status: true, exitDate: true, code: true } });
    expect(before).toEqual({ status: "INACTIVE", exitDate: null, code: listed.code });
    // An edit that keeps it inactive without an exit date is allowed (it is not a new deactivation).
    const after = await edit(listed.id, { address: "Old address, Mirpur" });
    expect(after).toMatchObject({ status: "INACTIVE", exitDate: null, address: "Old address, Mirpur" });
    await prisma.$executeRawUnsafe(`UPDATE "employees" SET "designation" = 'Retired' WHERE "id" = '${listed.id}'`);
    expect(await prisma.employee.findUniqueOrThrow({ where: { id: listed.id }, select: { status: true, exitDate: true } })).toEqual({ status: "INACTIVE", exitDate: null });
    // The list of legacy rows is fixed.
    expect(await sqlFail(`DELETE FROM "employee_p2_legacy_inactive" WHERE "employeeId" = '${listed.id}'`)).toMatch(/DMS_IMMUTABLE/);
    expect(await sqlFail(`UPDATE "employee_p2_legacy_inactive" SET "recordedAt" = now() WHERE "employeeId" = '${listed.id}'`)).toMatch(/DMS_IMMUTABLE/);
    const other = await emp({ name: "New Hand", mobile: "01711000011" });
    expect(await sqlFail(`INSERT INTO "employee_p2_legacy_inactive" ("employeeId") VALUES ('${other.id}')`)).toMatch(/DMS_IMMUTABLE/);
    expect(await sqlFail(`TRUNCATE "employee_p2_legacy_inactive"`)).toMatch(/DMS_IMMUTABLE: employee_p2_legacy_inactive cannot be truncated/);
    expect((await p2Check()).ok).toBe(true);
    // An inactive row without an exit date that is not on the list (a deactivation around the guard) is reported, by code only.
    await legacyInactive(other.id, false);
    const c = await p2Check();
    expect(c.ok).toBe(false);
    expect(c.problems).toEqual([`${other.code}: inactive without an exit date and not a recorded legacy row`]);
    await prisma.employee.update({ where: { id: other.id }, data: { exitDate: d("2026-12-10") } });
    expect((await p2Check()).ok).toBe(true);
  });

  it("Q2: no salary structure for an inactive employee without an exit date; allowed for one deactivated with an exit date", async () => {
    const old = await emp({ name: "Structure Legacy", mobile: "01711000012" });
    await legacyInactive(old.id, true);
    expect(await fail(prisma.employeeSalaryStructure.create({ data: { employeeId: old.id, effectiveFrom: d("2026-07-01"), gross: "15000", createdById: admin.user.id } })))
      .toMatch(/DMS_SALARY_STRUCTURE_EXIT_DATE_REQUIRED/);
    const left = await emp({ name: "Structure Leaver", mobile: "01711000013" });
    await edit(left.id, { status: "INACTIVE", exitDate: "2026-09-30", reason: "Contract ended" });
    const s = await prisma.employeeSalaryStructure.create({ data: { employeeId: left.id, effectiveFrom: d("2026-07-01"), gross: "15000", createdById: admin.user.id }, select: { id: true } });
    expect(s.id).toBeTruthy();
  });
});

describe("SR/DSR deactivation (Step 2 behaviour kept, P2 added)", () => {
  it("an SR/DSR is made inactive only with an exit date; the rest of Step 2 is unchanged", async () => {
    expect(await fieldErrors(createRep(admin.auth, { name: "Off Rep", type: "SR", mobile: "01911000020", status: "INACTIVE" }, meta))).toEqual({ exitDate: ["Set the exit date before making this employee inactive."] });
    const off = await createRep(admin.auth, { name: "Off Rep", type: "SR", mobile: "01911000020", status: "INACTIVE", exitDate: "2026-12-01" }, meta);
    expect(await getRep(off.id)).toMatchObject({ status: "INACTIVE", exitDate: "2026-12-01" });
    const sr = await createRep(admin.auth, { name: "Kamal", type: "SR", mobile: "01911000021" }, meta);
    expect(await getRep(sr.id)).toMatchObject({ status: "ACTIVE", exitDate: null });
    const base = { name: "Kamal", type: "SR", mobile: "01911000021" };
    expect(await fieldErrors(updateRep(admin.auth, sr.id, { ...base, status: "INACTIVE" }, meta))).toEqual({ exitDate: ["Set the exit date before making this employee inactive."] });
    expect((await getRep(sr.id)).status).toBe("ACTIVE");
    await updateRep(admin.auth, sr.id, { ...base, status: "INACTIVE", exitDate: "2026-12-15" }, meta);
    const r = await getRep(sr.id);
    expect(r).toMatchObject({ status: "INACTIVE", exitDate: "2026-12-15" });
    const row = await prisma.salesRepresentative.findUniqueOrThrow({ where: { id: sr.id }, select: { status: true, employee: { select: { status: true, exitDate: true } } } });
    expect(row).toEqual({ status: "INACTIVE", employee: { status: "INACTIVE", exitDate: d("2026-12-15") } });
    // An edit that does not mention the exit date keeps it; clearing it while inactive is refused.
    await updateRep(admin.auth, sr.id, { ...base, name: "Kamal Hossain", status: "INACTIVE" }, meta);
    expect(await getRep(sr.id)).toMatchObject({ name: "Kamal Hossain", exitDate: "2026-12-15" });
    expect(await fieldErrors(updateRep(admin.auth, sr.id, { ...base, status: "INACTIVE", exitDate: null }, meta))).toEqual({ exitDate: ["Set the exit date before making this employee inactive."] });
    // Reactivation works as before; the audit trail is the Step 2 one.
    await updateRep(admin.auth, sr.id, { ...base, status: "ACTIVE" }, meta);
    const acts = (await prisma.auditLog.findMany({ where: { entity: "SalesRepresentative", entityId: sr.id }, orderBy: { createdAt: "asc" } })).map((l) => l.action);
    expect(acts).toEqual(["CREATE", "DEACTIVATE", "UPDATE", "ACTIVATE"]);
  });

  it("the staff page does not change an SR/DSR's name, mobile, designation or status", async () => {
    const sr = await createRep(admin.auth, { name: "Babul", type: "DSR", mobile: "01911000022" }, meta);
    const id = (await prisma.salesRepresentative.findUniqueOrThrow({ where: { id: sr.id }, select: { employeeId: true } })).employeeId;
    expect(await fieldErrors(edit(id, { status: "INACTIVE", exitDate: "2026-12-15", reason: "x" }))).toEqual({ status: [`This employee is an SR/DSR (${sr.code}): change the status on the SR/DSR page.`] });
    expect(await fieldErrors(edit(id, { name: "Other" }))).toEqual({ name: [`This employee is an SR/DSR (${sr.code}): change the name on the SR/DSR page.`] });
    expect(await edit(id, { department: "Field Sales", email: "babul@example.com" })).toMatchObject({ name: "Babul", department: "Field Sales", email: "babul@example.com", rep: { id: sr.id } });
    expect(await fail(setEmployeeUser(manager.auth, id, { userId: null }, meta))).toMatch(/link the login on the SR\/DSR page/);
  });
});

describe("employee API (staff permissions; no NID or salary in or out)", () => {
  it("validates and persists the exit date; deactivation works through the API", async () => {
    let r = await call(employeesPost, "/api/v1/employees", manager, { method: "POST", body: profile({ name: "Api One", mobile: "01711000030", status: "INACTIVE" }) });
    expect([r.status, r.json.error?.code]).toEqual([422, "VALIDATION_ERROR"]);
    r = await call(employeesPost, "/api/v1/employees", manager, { method: "POST", body: profile({ name: "Api One", mobile: "01711000030" }) });
    expect(r.status).toBe(200);
    const e = r.json.data as { id: string; version: string };
    const body = { ...profile({ name: "Api One", mobile: "01711000030" }), expectedUpdatedAt: e.version };
    r = await call(employeePatch, `/api/v1/employees/${e.id}`, manager, { method: "PATCH", params: { id: e.id }, body: { ...body, status: "INACTIVE", reason: "Left" } });
    expect([r.status, r.json.error?.code]).toEqual([422, "VALIDATION_ERROR"]);
    r = await call(employeePatch, `/api/v1/employees/${e.id}`, manager, { method: "PATCH", params: { id: e.id }, body: { ...body, status: "INACTIVE", exitDate: "2026-12-12", reason: "Left" } });
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ status: "INACTIVE", exitDate: "2026-12-12" });
    r = await call(employeeGet, `/api/v1/employees/${e.id}`, viewer, { params: { id: e.id } });
    expect(r.json.data).toMatchObject({ status: "INACTIVE", exitDate: "2026-12-12" });
  });

  it("an unknown field (nid, salary) is refused; responses never carry them", async () => {
    for (const extra of [{ nid: "1234567890" }, { salary: "20000" }]) {
      const r = await call(employeesPost, "/api/v1/employees", manager, { method: "POST", body: profile({ name: "Api Two", mobile: "01711000031", ...extra }) });
      expect([r.status, r.json.error?.code]).toEqual([422, "VALIDATION_ERROR"]);
    }
    const list = await call(employeesGet, "/api/v1/employees?pageSize=100", viewer);
    expect(list.status).toBe(200);
    const rows = (list.json.data as { rows: Record<string, unknown>[] }).rows;
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) { expect(row).not.toHaveProperty("nid"); expect(row).not.toHaveProperty("salary"); }
    expect(list.text).not.toMatch(/"nid"|"salary"/);
  });

  it("staff:VIEW cannot create or edit; login links follow the rules", async () => {
    let r = await call(employeesPost, "/api/v1/employees", viewer, { method: "POST", body: profile({ name: "Api Three", mobile: "01711000032" }) });
    expect(r.status).toBe(403);
    const e = await emp({ name: "Linked", mobile: "01711000033" });
    r = await call(employeePatch, `/api/v1/employees/${e.id}`, viewer, { method: "PATCH", params: { id: e.id }, body: profile({ name: "Linked", mobile: "01711000033" }) });
    expect(r.status).toBe(403);
    const u = await userWithRole("DATA_ENTRY_OPERATOR");
    r = await call(employeeUserPut, `/api/v1/employees/${e.id}/user`, manager, { method: "PUT", params: { id: e.id }, body: { userId: admin.user.id } });
    expect([r.status, r.json.error?.code]).toEqual([422, "VALIDATION_ERROR"]); // Super Admin never linked
    r = await call(employeeUserPut, `/api/v1/employees/${e.id}/user`, manager, { method: "PUT", params: { id: e.id }, body: { userId: u.user.id } });
    expect(r.status).toBe(200);
    expect((await getEmployee(e.id)).user?.id).toBe(u.user.id);
    const e2 = await emp({ name: "Second", mobile: "01711000034" });
    r = await call(employeeUserPut, `/api/v1/employees/${e2.id}/user`, manager, { method: "PUT", params: { id: e2.id }, body: { userId: u.user.id } });
    expect(r.json.error?.message).toMatch(/already linked to another staff record/);
    r = await call(employeeUserPut, `/api/v1/employees/${e.id}/user`, manager, { method: "PUT", params: { id: e.id }, body: { userId: null } });
    expect(r.status).toBe(200);
    expect((await getEmployee(e.id)).user).toBeNull();
    expect((await employeeHistory(e.id)).map((h) => h.action).slice(0, 2)).toEqual(["UNLINK_USER", "LINK_USER"]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Final 6a/6b audit (20-12-2026): regression tests for the defects found and fixed.
describe("audit fixes", () => {
  it("SR/DSR page: an exit date before the employee's join date is a field error, not a database error", async () => {
    const sr = await createRep(admin.auth, { name: "Joiner", type: "SR", mobile: "01911000040" }, meta);
    const employeeId = (await prisma.salesRepresentative.findUniqueOrThrow({ where: { id: sr.id }, select: { employeeId: true } })).employeeId;
    await edit(employeeId, { joinDate: "2026-06-01" }); // join date is kept on the staff page
    const base = { name: "Joiner", type: "SR", mobile: "01911000040" };
    expect(await fieldErrors(updateRep(admin.auth, sr.id, { ...base, status: "INACTIVE", exitDate: "2026-05-31" }, meta))).toEqual({ exitDate: ["The exit date cannot be before the join date"] });
    expect(await getRep(sr.id)).toMatchObject({ status: "ACTIVE", exitDate: null });
    await updateRep(admin.auth, sr.id, { ...base, status: "INACTIVE", exitDate: "2026-06-01" }, meta);
    expect(await getRep(sr.id)).toMatchObject({ status: "INACTIVE", exitDate: "2026-06-01" });
  });

  it("SR/DSR page: the P2 check follows the employee's own status when it differs from the rep's", async () => {
    const sr = await createRep(admin.auth, { name: "Split", type: "SR", mobile: "01911000041" }, meta);
    // Legacy-style divergence (test database only): the rep row inactive, its employee still active.
    await prisma.$executeRawUnsafe(`UPDATE "sales_representatives" SET "status" = 'INACTIVE' WHERE "id" = '${sr.id}'`);
    expect(await fieldErrors(updateRep(admin.auth, sr.id, { name: "Split", type: "SR", mobile: "01911000041", status: "INACTIVE" }, meta)))
      .toEqual({ exitDate: ["Set the exit date before making this employee inactive."] });
    const row = await prisma.salesRepresentative.findUniqueOrThrow({ where: { id: sr.id }, select: { employee: { select: { status: true, exitDate: true } } } });
    expect(row.employee).toEqual({ status: "ACTIVE", exitDate: null });
  });

  it("the database's P2 refusal reaches the API as the readable rule, not an internal error", async () => {
    const e = await emp({ name: "Race", mobile: "01711000050" });
    let caught: unknown;
    try { await prisma.employee.update({ where: { id: e.id }, data: { status: "INACTIVE" } }); } catch (err) { caught = err; }
    const mapped = toAppError(caught);
    expect([mapped.code, mapped.message]).toEqual(["BUSINESS_RULE", "Set the exit date before making this employee inactive"]);
  });

  it("nobody links or unlinks their own login on the staff page (S10b, Q3)", async () => {
    const other = await userWithRole("MANAGER");
    const self = await emp({ name: "Manager Self", mobile: "01711000051" });
    expect(await fail(setEmployeeUser(manager.auth, self.id, { userId: manager.user.id }, meta))).toBe("You cannot link or unlink your own login; another user with staff:EDIT must do it.");
    let r = await call(employeeUserPut, `/api/v1/employees/${self.id}/user`, manager, { method: "PUT", params: { id: self.id }, body: { userId: manager.user.id } });
    expect([r.status, r.json.error?.code]).toEqual([422, "BUSINESS_RULE"]);
    await setEmployeeUser(other.auth, self.id, { userId: manager.user.id }, meta);
    expect((await getEmployee(self.id)).user?.id).toBe(manager.user.id);
    expect(await fail(setEmployeeUser(manager.auth, self.id, { userId: null }, meta))).toMatch(/your own login/);
    const elsewhere = await emp({ name: "Manager Elsewhere", mobile: "01711000052" });
    r = await call(employeeUserPut, `/api/v1/employees/${self.id}/user`, manager, { method: "PUT", params: { id: self.id }, body: { userId: null } });
    expect(r.status).toBe(422);
    expect((await getEmployee(self.id)).user?.id).toBe(manager.user.id); // unchanged
    expect((await getEmployee(elsewhere.id)).user).toBeNull();
    await setEmployeeUser(other.auth, self.id, { userId: null }, meta);
    expect((await getEmployee(self.id)).user).toBeNull();
  });
});
