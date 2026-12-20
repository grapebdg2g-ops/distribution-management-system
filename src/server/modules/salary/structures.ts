import "server-only";
import { prisma, type Db, type Tx } from "../../db";
import { AppError, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import { structureSchema, structureUpdateSchema } from "@/lib/validation/salary";
import { dbDateToISO, isoToDbDate } from "@/lib/dates";
import { monthLabel } from "@/lib/salary-calc";
import { salaryTx, SALARY_STRUCTURE_ENTITY, type Meta } from "./shared";

/**
 * Phase 5 Step 6c — salary structures (S2, S4, Q2; docs/PHASE5_STEP6C_PLAN.md §5.1). A structure starts on a month's
 * first day and holds the gross salary and the recurring components; the structure in force for a month is the latest
 * one starting on or before the month's first day. Never deleted. Once a submitted or posted sheet used it, or such a
 * sheet covers its month for the employee, it never changes — a change is a new structure from a later month. No new
 * structure for an employee who is inactive without an exit date (Q2). The database enforces the same (6a).
 */

const EXIT_DATE_FIRST = "Enter this employee's exit date before adding a salary structure.";

/** Employee fields this module reads (explicit selection; S13). */
const EMPLOYEE_SELECT = { id: true, code: true, name: true, status: true, exitDate: true } as const;

async function lockedFor(db: Db, structureId: string | null, employeeId: string, fromISO: string) {
  const [r] = await (db as Tx).$queryRaw<{ locked: boolean }[]>`
    SELECT dms_salary_structure_locked(${structureId ?? ""}, ${employeeId}, ${fromISO}::date) AS locked`;
  return r.locked;
}

function duplicateMonth(e: unknown): never {
  const err = e as { code?: string };
  if (err?.code === "P2002") {
    throw new AppError("VALIDATION_ERROR", "This employee already has a salary structure starting in that month", { fieldErrors: { effectiveFrom: ["Already used for this employee"] } });
  }
  throw e;
}

function lockedError(): never {
  throw rule("A submitted or posted salary sheet already uses this employee's salary for that month; start the structure from a later month.", { code: "STRUCTURE_LOCKED" });
}

export async function createStructure(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(structureSchema, raw);
  return salaryTx(actor, async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"salary_employee:" + v.employeeId}))`;
    const e = await tx.employee.findUnique({ where: { id: v.employeeId }, select: EMPLOYEE_SELECT });
    if (!e) throw new AppError("VALIDATION_ERROR", "Employee not found", { fieldErrors: { employeeId: ["Not found"] } });
    if (e.status === "INACTIVE" && !e.exitDate) throw rule(EXIT_DATE_FIRST, { code: "EXIT_DATE_REQUIRED" }); // Q2
    if (await lockedFor(tx, null, e.id, v.effectiveFrom)) lockedError();
    const s = await tx.employeeSalaryStructure.create({
      data: { employeeId: e.id, effectiveFrom: isoToDbDate(v.effectiveFrom), gross: v.gross, note: v.note, createdById: actor.user.id },
    }).catch(duplicateMonth);
    for (const c of v.components) await tx.employeeSalaryStructureComponent.create({ data: { structureId: s.id, name: c.name, type: c.type, amount: c.amount, note: c.note } });
    await audit(tx, {
      userId: actor.user.id, action: "CREATE", entity: SALARY_STRUCTURE_ENTITY, entityId: s.id,
      after: { employeeId: e.id, effectiveFrom: v.effectiveFrom, gross: v.gross, note: v.note, components: v.components },
      ...meta,
    });
    return { id: s.id };
  });
}

/** Correct a structure no submitted or posted sheet has used (its month, gross, note and recurring components). */
export async function updateStructure(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(structureUpdateSchema, raw);
  return salaryTx(actor, async (tx) => {
    const found = await tx.employeeSalaryStructure.findUnique({ where: { id }, select: { employeeId: true } });
    if (!found) throw notFound("Salary structure");
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"salary_employee:" + found.employeeId}))`;
    await tx.$queryRaw`SELECT "id" FROM "employee_salary_structures" WHERE "id" = ${id} FOR UPDATE`;
    const s = await tx.employeeSalaryStructure.findUniqueOrThrow({ where: { id }, include: { components: true } });
    const from = dbDateToISO(s.effectiveFrom);
    if (await lockedFor(tx, id, s.employeeId, from) || await lockedFor(tx, id, s.employeeId, v.effectiveFrom)) lockedError();
    const before = {
      effectiveFrom: from, gross: s.gross.toString(), note: s.note,
      components: s.components.map((c) => ({ name: c.name, type: c.type, amount: c.amount.toString(), note: c.note })),
    };
    await tx.employeeSalaryStructure.update({
      where: { id }, data: { effectiveFrom: isoToDbDate(v.effectiveFrom), gross: v.gross, note: v.note, updatedById: actor.user.id },
    }).catch(duplicateMonth);
    await tx.employeeSalaryStructureComponent.deleteMany({ where: { structureId: id } });
    for (const c of v.components) await tx.employeeSalaryStructureComponent.create({ data: { structureId: id, name: c.name, type: c.type, amount: c.amount, note: c.note } });
    await audit(tx, {
      userId: actor.user.id, action: "UPDATE", entity: SALARY_STRUCTURE_ENTITY, entityId: id,
      before, after: { effectiveFrom: v.effectiveFrom, gross: v.gross, note: v.note, components: v.components }, ...meta,
    });
    return { id };
  });
}

/** Structures with their components, newest first; `locked` = used by a submitted or posted sheet. */
export async function listStructures(q: { employeeId?: string } = {}) {
  const rows = await prisma.employeeSalaryStructure.findMany({
    where: q.employeeId ? { employeeId: q.employeeId } : {},
    include: { components: { orderBy: [{ type: "asc" }, { name: "asc" }] }, employee: { select: EMPLOYEE_SELECT } },
    orderBy: [{ employeeId: "asc" }, { effectiveFrom: "desc" }],
    take: 500,
  });
  const locked = rows.length
    ? new Set((await prisma.$queryRaw<{ id: string }[]>`
        SELECT s."id" FROM "employee_salary_structures" s
         WHERE s."id" = ANY(${rows.map((r) => r.id)}::text[]) AND dms_salary_structure_locked(s."id", s."employeeId", s."effectiveFrom")`).map((r) => r.id))
    : new Set<string>();
  const users = await userNames(rows.flatMap((r) => [r.createdById, r.updatedById]));
  return rows.map((r) => ({
    id: r.id, employee: r.employee, effectiveFrom: dbDateToISO(r.effectiveFrom), month: monthLabel(dbDateToISO(r.effectiveFrom)),
    gross: r.gross.toString(), note: r.note, locked: locked.has(r.id),
    components: r.components.map((c) => ({ id: c.id, name: c.name, type: c.type, amount: c.amount.toString(), note: c.note })),
    createdBy: users.get(r.createdById) ?? "", updatedBy: r.updatedById ? users.get(r.updatedById) ?? "" : null,
    createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt?.toISOString() ?? null,
  }));
}

/** Employees for the structure form (explicit selection; Q2: those inactive without an exit date are flagged). */
export async function structureEmployees() {
  const rows = await prisma.employee.findMany({ select: { ...EMPLOYEE_SELECT, joinDate: true }, orderBy: { code: "asc" } });
  return rows.map((e) => ({
    id: e.id, code: e.code, name: e.name, status: e.status,
    joinDate: e.joinDate ? dbDateToISO(e.joinDate) : null, exitDate: e.exitDate ? dbDateToISO(e.exitDate) : null,
    needsExitDate: e.status === "INACTIVE" && !e.exitDate,
  }));
}

export async function userNames(ids: (string | null | undefined)[]) {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (!list.length) return new Map<string, string>();
  return new Map((await prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
}
