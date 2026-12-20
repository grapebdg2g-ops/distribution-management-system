import "server-only";
import { prisma, withTx, Prisma, type Db } from "../../db";
import { AppError, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import { can, type AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { repSchema, repUserSchema } from "@/lib/validation/customers";
import { SUPER_ADMIN } from "@/lib/permissions";
import type { RepScope } from "./scope";
import { nextCode } from "../catalog/service";
import { dbDateToISO, isoToDbDate } from "@/lib/dates";

/** P2 (docs/PHASE5_STEP6_PLAN.md §4.1, §15.2 item 8): the same message as the employee page; the database refuses the same. */
const EXIT_DATE_REQUIRED = "Set the exit date before making this employee inactive.";

type Meta = { ip?: string | null; requestId?: string | null };
const ci = "insensitive" as const;

/**
 * SR/DSR list (Phase 3 decision Q2: name, type, mobile, active) with the Phase 5 profile (M1): managed area,
 * supervisor (DSR -> SR, one level, P5-Q2) and an optional linked user account for SR self-service (P5-Q5).
 * Each SR/DSR is a sales-representative record linked to a basic staff record holding the name and mobile.
 */
const DESIGNATION = { SR: "Sales Representative", DSR: "Delivery Sales Representative" } as const;

function fieldError(field: string, message: string) {
  return new AppError("VALIDATION_ERROR", message, { fieldErrors: { [field]: [message] } });
}

const REP_INCLUDE = {
  employee: { select: { name: true, mobile: true, exitDate: true, user: { select: { id: true, username: true, fullName: true, status: true } } } },
  areaRef: { select: { id: true, name: true, status: true } },
  supervisor: { select: { id: true, code: true, employee: { select: { name: true } } } },
  _count: { select: { assignments: { where: { endedAt: null } }, team: { where: { status: "ACTIVE" as const } } } },
} as const;
type RepRow = Prisma.SalesRepresentativeGetPayload<{ include: typeof REP_INCLUDE }>;

const view = (r: RepRow) => ({
  id: r.id, code: r.code, type: r.type, status: r.status, createdAt: r.createdAt, name: r.employee.name, mobile: r.employee.mobile ?? "",
  exitDate: r.employee.exitDate ? dbDateToISO(r.employee.exitDate) : null, // P2 (Phase 5 Step 6b)
  areaId: r.areaId, areaName: r.areaRef?.name ?? null, areaActive: r.areaRef ? r.areaRef.status === "ACTIVE" : null,
  supervisorId: r.supervisorId, supervisorName: r.supervisor ? `${r.supervisor.employee.name} (${r.supervisor.code})` : null,
  user: r.employee.user ? { id: r.employee.user.id, username: r.employee.user.username, fullName: r.employee.user.fullName, status: r.employee.user.status } : null,
  customers: r._count.assignments, activeDsrs: r._count.team,
});
export type RepView = ReturnType<typeof view>;

export async function listReps(q: ListQuery & { status?: string; type?: string; areaId?: string; supervisorId?: string }, scope: RepScope = null) {
  const where: Prisma.SalesRepresentativeWhereInput = {
    ...(scope ? { id: scope.repId } : {}),
    ...(q.search ? { OR: [
      { code: { contains: q.search, mode: ci } }, { employee: { name: { contains: q.search, mode: ci } } }, { employee: { mobile: { contains: q.search } } },
    ] } : {}),
    ...(q.status === "ACTIVE" || q.status === "INACTIVE" ? { status: q.status } : {}),
    ...(q.type === "SR" || q.type === "DSR" ? { type: q.type } : {}),
    ...(q.areaId ? { areaId: q.areaId } : {}),
    ...(q.supervisorId ? { supervisorId: q.supervisorId } : {}),
  };
  const orderBy: Prisma.SalesRepresentativeOrderByWithRelationInput =
    q.sort === "code" ? { code: q.dir } : q.sort === "type" ? { type: q.dir } : { employee: { name: q.sort === "name" ? q.dir : "asc" } };
  const [rows, total] = await Promise.all([
    prisma.salesRepresentative.findMany({ where, orderBy, include: REP_INCLUDE, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.salesRepresentative.count({ where }),
  ]);
  return { rows: rows.map(view), total };
}

export async function allReps() {
  const rows = await prisma.salesRepresentative.findMany({ include: REP_INCLUDE, orderBy: { employee: { name: "asc" } } });
  return rows.map(view);
}

export async function getRep(id: string, scope: RepScope = null) {
  if (scope && scope.repId !== id) throw notFound("SR/DSR");
  const r = await prisma.salesRepresentative.findUnique({ where: { id }, include: REP_INCLUDE });
  if (!r) throw notFound("SR/DSR");
  return view(r);
}

async function assertMobileFree(db: Db, mobile: string, selfEmployeeId?: string) {
  const dup = await db.salesRepresentative.findFirst({
    where: { employee: { mobile, ...(selfEmployeeId ? { NOT: { id: selfEmployeeId } } : {}) } },
    include: { employee: { select: { name: true } } },
  });
  if (dup) throw fieldError("mobile", `${dup.employee.name} (${dup.code}) already uses this mobile number`);
}

/** Area: an active managed area, or one the rep already holds. Supervisor (P5-Q2): only a DSR has one, an active SR. */
async function checkProfile(db: Db, v: { type: "SR" | "DSR"; areaId: string | null; supervisorId: string | null }, self?: { id: string; areaId: string | null; supervisorId: string | null }) {
  if (v.areaId && v.areaId !== self?.areaId) {
    const a = await db.area.findUnique({ where: { id: v.areaId } });
    if (!a) throw fieldError("areaId", "Area not found");
    if (a.status !== "ACTIVE") throw fieldError("areaId", "This area is inactive and cannot be given to a rep");
  }
  if (v.type === "SR" && v.supervisorId) throw fieldError("supervisorId", "An SR has no supervisor; only a DSR works under an SR");
  if (v.supervisorId && v.supervisorId !== self?.supervisorId) {
    if (v.supervisorId === self?.id) throw fieldError("supervisorId", "A rep cannot supervise itself");
    const sup = await db.salesRepresentative.findUnique({ where: { id: v.supervisorId } });
    if (!sup || sup.type !== "SR" || sup.status !== "ACTIVE") throw fieldError("supervisorId", "The supervisor must be an active SR");
  }
}

/** Deactivation (M1) is refused while the rep has assigned customers, active DSRs or an SR Receivable / Commission Payable balance. */
async function assertMayDeactivate(db: Db, id: string) {
  const customers = await db.customerRepAssignment.count({ where: { repId: id, endedAt: null } });
  if (customers) throw rule(`This SR/DSR still has ${customers} assigned customer(s). Reassign them first.`);
  const dsrs = await db.salesRepresentative.count({ where: { supervisorId: id, status: "ACTIVE" } });
  if (dsrs) throw rule(`This SR still supervises ${dsrs} active DSR(s). Move or deactivate them first.`);
  const [b] = await db.$queryRaw<{ sr: string; com: string }[]>`
    SELECT COALESCE(SUM(CASE WHEN a."systemKey" = 'SR_RECEIVABLE' THEN l."debit" - l."credit" END), 0)::text AS sr,
           COALESCE(SUM(CASE WHEN a."systemKey" = 'COMMISSION_PAYABLE' THEN l."credit" - l."debit" END), 0)::text AS com
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" a ON a."id" = l."accountId" WHERE l."salesRepId" = ${id}`;
  if (Number(b.sr) !== 0) throw rule(`This SR/DSR has an open SR Receivable balance of ৳${b.sr}. Settle it first.`);
  if (Number(b.com) !== 0) throw rule(`This SR/DSR has unpaid commission of ৳${b.com}. Pay or offset it first.`);
}

export async function createRep(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(repSchema, raw);
  return withTx(async (tx) => {
    await assertMobileFree(tx, v.mobile);
    await checkProfile(tx, { type: v.type, areaId: v.areaId, supervisorId: v.supervisorId });
    if (v.status === "INACTIVE" && !v.exitDate) throw fieldError("exitDate", EXIT_DATE_REQUIRED);
    const empCode = await nextCode(tx, "employee_code_seq", "EMP", async (c) => !!(await tx.employee.findUnique({ where: { code: c }, select: { id: true } })));
    const code = await nextCode(tx, "rep_code_seq", v.type, async (c) => !!(await tx.salesRepresentative.findUnique({ where: { code: c } })));
    const employee = await tx.employee.create({
      data: { code: empCode, name: v.name, mobile: v.mobile, designation: DESIGNATION[v.type], status: v.status, exitDate: v.exitDate ? isoToDbDate(v.exitDate) : null, createdById: actor.user.id, updatedById: actor.user.id },
      select: { id: true },
    });
    const rep = await tx.salesRepresentative.create({ data: { code, type: v.type, employeeId: employee.id, status: v.status, areaId: v.areaId, supervisorId: v.supervisorId } });
    const after = { id: rep.id, code, type: v.type, name: v.name, mobile: v.mobile, status: v.status, areaId: v.areaId, supervisorId: v.supervisorId, ...(v.exitDate ? { exitDate: v.exitDate } : {}) };
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "SalesRepresentative", entityId: rep.id, after, ...meta });
    return after;
  });
}

/** Edit name, type, mobile, area, supervisor and status (deactivate / reactivate) — all `sr:EDIT`. Never deleted. */
export async function updateRep(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(repSchema, raw);
  const given = (raw ?? {}) as Record<string, unknown>;
  return withTx(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "sales_representatives" WHERE "id" = ${id} FOR UPDATE`;
    // S13: only the employee fields used here (never the legacy `nid` / `salary` columns).
    const rep = await tx.salesRepresentative.findUnique({ where: { id }, include: { employee: { select: { name: true, mobile: true, status: true, joinDate: true, exitDate: true } } } });
    if (!rep) throw notFound("SR/DSR");
    // A client that does not send the Phase 5 fields keeps them as they are.
    const areaId = "areaId" in given ? v.areaId : rep.areaId;
    const supervisorId = "supervisorId" in given ? v.supervisorId : v.type === "SR" ? null : rep.supervisorId;
    await assertMobileFree(tx, v.mobile, rep.employeeId);
    await checkProfile(tx, { type: v.type, areaId, supervisorId }, rep);
    if (rep.type === "SR" && v.type === "DSR" && (await tx.salesRepresentative.count({ where: { supervisorId: id } }))) {
      throw fieldError("type", "This SR supervises DSRs and cannot become a DSR");
    }
    if (rep.status === "ACTIVE" && v.status === "INACTIVE") await assertMayDeactivate(tx, id);
    // P2 (Phase 5 Step 6b): the employee's exit date is given here, or already on the employee record.
    const exitGiven = "exitDate" in given;
    const exitDate = exitGiven ? v.exitDate : rep.employee.exitDate ? dbDateToISO(rep.employee.exitDate) : null;
    // The employee's own status decides (it is the row the database guard checks), as does the rep's.
    if (v.status === "INACTIVE" && !exitDate && (rep.status === "ACTIVE" || rep.employee.status === "ACTIVE" || rep.employee.exitDate)) {
      throw fieldError("exitDate", EXIT_DATE_REQUIRED);
    }
    // The exit date is never before the join date (database check employees_exit_after_join).
    if (exitGiven && exitDate && rep.employee.joinDate && exitDate < dbDateToISO(rep.employee.joinDate)) {
      throw fieldError("exitDate", "The exit date cannot be before the join date");
    }
    const before = { code: rep.code, type: rep.type, name: rep.employee.name, mobile: rep.employee.mobile, status: rep.status, areaId: rep.areaId, supervisorId: rep.supervisorId };
    await tx.employee.update({
      where: { id: rep.employeeId },
      data: { name: v.name, mobile: v.mobile, designation: DESIGNATION[v.type], status: v.status, ...(exitGiven ? { exitDate: exitDate ? isoToDbDate(exitDate) : null } : {}), updatedById: actor.user.id },
      select: { id: true },
    });
    await tx.salesRepresentative.update({ where: { id }, data: { type: v.type, status: v.status, areaId, supervisorId } });
    const after = { code: rep.code, type: v.type, name: v.name, mobile: v.mobile, status: v.status, areaId, supervisorId, ...(exitGiven ? { exitDate } : {}) };
    const action = before.status !== v.status ? (v.status === "ACTIVE" ? "ACTIVATE" : "DEACTIVATE") : "UPDATE";
    await audit(tx, { userId: actor.user.id, action, entity: "SalesRepresentative", entityId: id, before, after, ...meta });
    return { id, ...after };
  });
}

/**
 * Link a user account to the rep for SR self-service (P5-Q5), or unlink (userId null). The linked account sees
 * only this rep's assigned customers and their documents. Super Admin accounts are never linked; an account
 * already linked to another staff record must be unlinked there first.
 */
export async function setRepUser(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(repUserSchema, raw);
  return withTx(async (tx) => {
    const rep = await tx.salesRepresentative.findUnique({ where: { id }, include: { employee: { select: { user: { select: { id: true } } } } } });
    if (!rep) throw notFound("SR/DSR");
    const current = rep.employee.user;
    if (current?.id === v.userId) return { id, userId: v.userId };
    if (v.userId) {
      const u = await tx.user.findUnique({ where: { id: v.userId }, include: { role: true } });
      if (!u) throw fieldError("userId", "User not found");
      if (u.role.code === SUPER_ADMIN) throw fieldError("userId", "A Super Admin account cannot be an SR/DSR self-service account");
      if (u.status !== "ACTIVE") throw fieldError("userId", "Only an active user account can be linked");
      if (u.employeeId) throw fieldError("userId", "This user is already linked to another staff record");
    }
    if (current) await tx.user.update({ where: { id: current.id }, data: { employeeId: null } });
    if (v.userId) await tx.user.update({ where: { id: v.userId }, data: { employeeId: rep.employeeId } });
    await audit(tx, { userId: actor.user.id, action: v.userId ? "LINK_USER" : "UNLINK_USER", entity: "SalesRepresentative", entityId: id, before: { userId: current?.id ?? null }, after: { userId: v.userId }, ...meta });
    return { id, userId: v.userId };
  });
}

/** Users that may be linked to a rep: active, not Super Admin, not linked to any staff record (plus the current one). */
export async function linkableUsers(keep?: string | null) {
  return prisma.user.findMany({
    where: { OR: [{ status: "ACTIVE", employeeId: null, role: { code: { not: SUPER_ADMIN } } }, ...(keep ? [{ id: keep }] : [])] },
    select: { id: true, username: true, fullName: true, role: { select: { name: true } } }, orderBy: { fullName: "asc" },
  });
}

/** Who may pick an SR/DSR on a document: the SR list itself, or anyone entering orders, invoices or collections. */
export function canPickRep(auth: AuthContext) {
  return can(auth, "sr", "VIEW") || can(auth, "orders", "CREATE") || can(auth, "orders", "EDIT") || can(auth, "sales", "CREATE") || can(auth, "sales", "EDIT") || can(auth, "sales", "POST");
}

export type RepOption = { id: string; code: string; name: string; type: string };

/** Active SR/DSRs for new documents; `keep` adds the ones already on a document even if inactive. */
export async function repOptions(keep: (string | null | undefined)[] = [], scope: RepScope = null): Promise<RepOption[]> {
  const ids = keep.filter((x): x is string => !!x);
  const rows = await prisma.salesRepresentative.findMany({
    where: { OR: [{ status: "ACTIVE" }, ...(ids.length ? [{ id: { in: ids } }] : [])], ...(scope ? { id: scope.repId } : {}) },
    include: { employee: { select: { name: true } } },
    orderBy: { employee: { name: "asc" } },
  });
  return rows.map((r) => ({ id: r.id, code: r.code, name: r.employee.name, type: r.type }));
}

/** A document may reference only an active SR/DSR (or keep the one it already has). */
export async function assertRepUsable(db: Db, repId: string | null | undefined, current?: string | null) {
  if (!repId || repId === current) return;
  const r = await db.salesRepresentative.findUnique({ where: { id: repId } });
  if (!r) throw fieldError("salesRepId", "SR/DSR not found");
  if (r.status !== "ACTIVE") throw fieldError("salesRepId", "This SR/DSR is inactive and cannot be selected on new documents");
}
