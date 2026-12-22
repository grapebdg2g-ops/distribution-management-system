import "server-only";
import { prisma, withTx, type Db, type Prisma } from "../../db";
import { AppError, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { employeeSchema, employeeUserSchema, type EmployeeInput } from "@/lib/validation/staff";
import { SUPER_ADMIN } from "@/lib/permissions";
import { dbDateToISO, isoToDbDate } from "@/lib/dates";
import { nextCode } from "../catalog/service";

/**
 * Employee profiles (docs/PHASE5_STEP6_PLAN.md §4.1, §8.1, §8.2; Phase 5 Step 6b). Never deleted; made inactive only
 * with an exit date (P2, also refused by the database, migration 20261220001000). No NID and no salary: the legacy
 * columns are never read or written (S13) — every query here names its fields. Salary data is not part of a profile
 * (B2): it lives behind salary:VIEW (sub-step 6c onwards). For an SR/DSR, name, mobile, designation and status belong
 * to the SR/DSR page; this page keeps them read-only.
 */
type Meta = { ip?: string | null; requestId?: string | null };
const ci = "insensitive" as const;
const EXIT_DATE_REQUIRED = "Set the exit date before making this employee inactive.";

function fieldError(field: string, message: string) {
  return new AppError("VALIDATION_ERROR", message, { fieldErrors: { [field]: [message] } });
}

/** The fields a profile shows (explicit: never `nid` or `salary`, S13). */
const EMPLOYEE_SELECT = {
  id: true, code: true, name: true, designation: true, department: true, mobile: true, email: true, address: true,
  joinDate: true, exitDate: true, status: true, createdAt: true, updatedAt: true,
  user: { select: { id: true, username: true, fullName: true, status: true } },
  salesRep: { select: { id: true, code: true, type: true, status: true } },
} as const satisfies Prisma.EmployeeSelect;
type EmployeeRow = Prisma.EmployeeGetPayload<{ select: typeof EMPLOYEE_SELECT }>;

const version = (e: { updatedAt: Date }) => e.updatedAt.toISOString();
const iso = (d: Date | null) => (d ? dbDateToISO(d) : null);

const view = (e: EmployeeRow) => ({
  id: e.id, code: e.code, name: e.name, designation: e.designation, department: e.department, mobile: e.mobile, email: e.email,
  address: e.address, joinDate: iso(e.joinDate), exitDate: iso(e.exitDate), status: e.status, createdAt: e.createdAt, version: version(e),
  user: e.user ? { id: e.user.id, username: e.user.username, fullName: e.user.fullName, status: e.user.status } : null,
  rep: e.salesRep ? { id: e.salesRep.id, code: e.salesRep.code, type: e.salesRep.type, status: e.salesRep.status } : null,
});
export type EmployeeView = ReturnType<typeof view>;

/** What an audit entry records of a profile (no legacy field; no salary data). */
const snapshot = (e: Pick<EmployeeView, "name" | "designation" | "department" | "mobile" | "email" | "address" | "joinDate" | "exitDate" | "status">) => ({
  name: e.name, designation: e.designation, department: e.department, mobile: e.mobile, email: e.email, address: e.address,
  joinDate: e.joinDate, exitDate: e.exitDate, status: e.status,
});

export async function listEmployees(q: ListQuery & { status?: string; kind?: string }) {
  const where: Prisma.EmployeeWhereInput = {
    ...(q.search ? { OR: [
      { code: { contains: q.search, mode: ci } }, { name: { contains: q.search, mode: ci } }, { mobile: { contains: q.search } },
      { designation: { contains: q.search, mode: ci } }, { department: { contains: q.search, mode: ci } },
    ] } : {}),
    ...(q.status === "ACTIVE" || q.status === "INACTIVE" ? { status: q.status } : {}),
    ...(q.kind === "REP" ? { salesRep: { isNot: null } } : q.kind === "OTHER" ? { salesRep: { is: null } } : {}),
  };
  const sortable = { code: "code", name: "name", department: "department", joinDate: "joinDate", exitDate: "exitDate" } as const;
  const field = sortable[(q.sort ?? "") as keyof typeof sortable];
  const orderBy: Prisma.EmployeeOrderByWithRelationInput = field ? { [field]: q.dir } : { name: "asc" };
  const [rows, total] = await Promise.all([
    prisma.employee.findMany({ where, orderBy, select: EMPLOYEE_SELECT, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.employee.count({ where }),
  ]);
  return { rows: rows.map(view), total };
}

export async function getEmployee(id: string) {
  const e = await prisma.employee.findUnique({ where: { id }, select: EMPLOYEE_SELECT });
  if (!e) throw notFound("Employee");
  return view(e);
}

/** Profile history from the audit log (the profile's own entries and, for an SR/DSR, the rep's). */
export async function employeeHistory(id: string) {
  const e = await prisma.employee.findUnique({ where: { id }, select: { salesRep: { select: { id: true } } } });
  if (!e) throw notFound("Employee");
  const or: Prisma.AuditLogWhereInput[] = [{ entity: "Employee", entityId: id }];
  if (e.salesRep) or.push({ entity: "SalesRepresentative", entityId: e.salesRep.id });
  return prisma.auditLog.findMany({
    where: { OR: or }, orderBy: { createdAt: "desc" }, take: 50,
    select: { id: true, action: true, entity: true, before: true, after: true, createdAt: true, user: { select: { fullName: true } } },
  });
}

function data(v: EmployeeInput) {
  return {
    name: v.name, designation: v.designation, department: v.department, mobile: v.mobile, email: v.email, address: v.address,
    joinDate: v.joinDate ? isoToDbDate(v.joinDate) : null, exitDate: v.exitDate ? isoToDbDate(v.exitDate) : null, status: v.status,
  };
}

export async function createEmployee(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(employeeSchema, raw);
  if (v.status === "INACTIVE" && !v.exitDate) throw fieldError("exitDate", EXIT_DATE_REQUIRED); // P2
  return withTx(async (tx) => {
    const code = await nextCode(tx, "employee_code_seq", "EMP", async (c) => !!(await tx.employee.findUnique({ where: { code: c }, select: { id: true } })));
    const e = await tx.employee.create({ data: { code, ...data(v), createdById: actor.user.id, updatedById: actor.user.id }, select: EMPLOYEE_SELECT });
    const out = view(e);
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "Employee", entityId: e.id, after: { code, ...snapshot(out), ...(v.status === "INACTIVE" ? { reason: v.reason } : {}) }, ...meta });
    return out;
  });
}

/**
 * Edit a profile (staff:EDIT). P2: making the employee inactive needs the exit date and a reason. For an SR/DSR,
 * name, mobile, designation and status are changed on the SR/DSR page only.
 */
export async function updateEmployee(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(employeeSchema, raw);
  return withTx(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "employees" WHERE "id" = ${id} FOR UPDATE`;
    const cur = await tx.employee.findUnique({ where: { id }, select: EMPLOYEE_SELECT });
    if (!cur) throw notFound("Employee");
    const before = view(cur);
    if (v.expectedUpdatedAt && v.expectedUpdatedAt !== before.version) {
      throw new AppError("CONFLICT", "This employee was changed by someone else. Reload the page and try again.");
    }
    if (before.rep) {
      const owned: [keyof EmployeeInput, unknown, unknown][] = [["name", v.name, before.name], ["mobile", v.mobile, before.mobile], ["designation", v.designation, before.designation], ["status", v.status, before.status]];
      const changed = owned.find(([, a, b]) => (a ?? null) !== (b ?? null));
      if (changed) throw fieldError(changed[0], `This employee is an SR/DSR (${before.rep.code}): change the ${changed[0]} on the SR/DSR page.`);
    }
    const deactivating = before.status === "ACTIVE" && v.status === "INACTIVE";
    if (deactivating && !v.reason) throw fieldError("reason", "Give a reason for making this employee inactive");
    // P2: the database refuses the same (DMS_EMPLOYEE_EXIT_DATE_REQUIRED); an inactive employee keeps an exit date it has.
    if (v.status === "INACTIVE" && !v.exitDate && (deactivating || before.exitDate)) throw fieldError("exitDate", EXIT_DATE_REQUIRED);
    const e = await tx.employee.update({ where: { id }, data: { ...data(v), updatedById: actor.user.id }, select: EMPLOYEE_SELECT });
    const after = view(e);
    const action = before.status !== after.status ? (after.status === "ACTIVE" ? "ACTIVATE" : "DEACTIVATE") : "UPDATE";
    await audit(tx, { userId: actor.user.id, action, entity: "Employee", entityId: id, before: snapshot(before), after: { ...snapshot(after), ...(deactivating ? { reason: v.reason } : {}) }, ...meta });
    return after;
  });
}

/**
 * Link a login to an employee who is not an SR/DSR (an SR/DSR's self-service login is linked on the SR/DSR page), or
 * unlink it (userId null). Super Admin accounts are never linked; an account already linked elsewhere is refused. A user
 * never changes the link of their own login (S10b and Q3 rely on it to recognise a user's own salary).
 */
export async function setEmployeeUser(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(employeeUserSchema, raw);
  return withTx(async (tx) => {
    const e = await tx.employee.findUnique({ where: { id }, select: { id: true, user: { select: { id: true } }, salesRep: { select: { code: true } } } });
    if (!e) throw notFound("Employee");
    if (e.salesRep) throw rule(`This employee is an SR/DSR (${e.salesRep.code}): link the login on the SR/DSR page.`);
    const current = e.user;
    if (current?.id === v.userId) return { id, userId: v.userId };
    // S10b and Q3 recognise a user's own salary through this link: nobody changes the link of their own login.
    if (current?.id === actor.user.id || v.userId === actor.user.id) {
      throw rule("You cannot link or unlink your own login; another user with staff:EDIT must do it.");
    }
    if (v.userId) {
      const u = await tx.user.findUnique({ where: { id: v.userId }, select: { status: true, employeeId: true, role: { select: { code: true } } } });
      if (!u) throw fieldError("userId", "User not found");
      if (u.role.code === SUPER_ADMIN) throw fieldError("userId", "A Super Admin account cannot be linked to a staff record");
      if (u.status !== "ACTIVE") throw fieldError("userId", "Only an active user account can be linked");
      if (u.employeeId) throw fieldError("userId", "This user is already linked to another staff record");
    }
    if (current) await tx.user.update({ where: { id: current.id }, data: { employeeId: null }, select: { id: true } });
    if (v.userId) await tx.user.update({ where: { id: v.userId }, data: { employeeId: id }, select: { id: true } });
    await audit(tx, { userId: actor.user.id, action: v.userId ? "LINK_USER" : "UNLINK_USER", entity: "Employee", entityId: id, before: { userId: current?.id ?? null }, after: { userId: v.userId }, ...meta });
    return { id, userId: v.userId };
  });
}

/** Users that may be linked to an employee: active, not Super Admin, not linked to any staff record (plus the current one). */
export async function linkableStaffUsers(db: Db = prisma, keep?: string | null) {
  return db.user.findMany({
    where: { OR: [{ status: "ACTIVE", employeeId: null, role: { code: { not: SUPER_ADMIN } } }, ...(keep ? [{ id: keep }] : [])] },
    select: { id: true, username: true, fullName: true, role: { select: { name: true } } }, orderBy: { fullName: "asc" },
  });
}

/**
 * Phase 5 Step 6e (parent plan §9.1, SR6): the employee list as CSV — profile fields only, never `nid` / `salary`
 * (S13) and no salary data (B2). staff:VIEW + staff:EXPORT; audited EXPORT with the filters and row count.
 */
export async function exportEmployeesCsv(actor: AuthContext, q: { search?: string; status?: string; kind?: string }, meta: Meta) {
  const where: Prisma.EmployeeWhereInput = {
    ...(q.search ? { OR: [
      { code: { contains: q.search, mode: ci } }, { name: { contains: q.search, mode: ci } }, { mobile: { contains: q.search } },
      { designation: { contains: q.search, mode: ci } }, { department: { contains: q.search, mode: ci } },
    ] } : {}),
    ...(q.status === "ACTIVE" || q.status === "INACTIVE" ? { status: q.status } : {}),
    ...(q.kind === "REP" ? { salesRep: { isNot: null } } : q.kind === "OTHER" ? { salesRep: { is: null } } : {}),
  };
  const rows = (await prisma.employee.findMany({ where, orderBy: { code: "asc" }, select: EMPLOYEE_SELECT, take: 10000 })).map(view);
  const filters = Object.fromEntries(Object.entries({ search: q.search, status: q.status, kind: q.kind }).filter(([, v]) => v));
  await audit(prisma, { userId: actor.user.id, action: "EXPORT", entity: "Employee", entityId: "employee-list", after: { format: "CSV", filters, rowCount: rows.length }, ...meta });
  const d = (v: string | null) => (v ? v.split("-").reverse().join("-") : "");
  return {
    fileName: "employees.csv",
    rows: [
      ["Code", "Name", "Designation", "Department", "Mobile", "E-mail", "Address", "Join date", "Exit date", "Status", "SR/DSR", "Login"],
      ...rows.map((e) => [e.code, e.name, e.designation, e.department, e.mobile, e.email, e.address, d(e.joinDate), d(e.exitDate), e.status, e.rep ? `${e.rep.type} ${e.rep.code}` : "", e.user?.username ?? ""]),
    ],
  };
}
