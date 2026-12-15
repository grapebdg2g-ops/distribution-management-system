import "server-only";
import { prisma, withTx, Prisma, type Db } from "../../db";
import { AppError, notFound } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import { can, type AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { repSchema } from "@/lib/validation/customers";
import { nextCode } from "../catalog/service";

type Meta = { ip?: string | null; requestId?: string | null };
const ci = "insensitive" as const;

/**
 * Minimal SR/DSR list (decision Q2): name, type, mobile, active. Each SR/DSR is a sales-representative
 * record linked to a basic staff record holding the name and mobile. Commission, targets, SR receivables
 * and field cash are Phase 5.
 */
const DESIGNATION = { SR: "Sales Representative", DSR: "Delivery Sales Representative" } as const;

function fieldError(field: string, message: string) {
  return new AppError("VALIDATION_ERROR", message, { fieldErrors: { [field]: [message] } });
}

const view = (r: { id: string; code: string; type: string; status: string; createdAt: Date; employee: { name: string; mobile: string | null } }) => ({
  id: r.id, code: r.code, type: r.type, status: r.status, createdAt: r.createdAt, name: r.employee.name, mobile: r.employee.mobile ?? "",
});

export async function listReps(q: ListQuery & { status?: string; type?: string }) {
  const where: Prisma.SalesRepresentativeWhereInput = {
    ...(q.search ? { OR: [
      { code: { contains: q.search, mode: ci } }, { employee: { name: { contains: q.search, mode: ci } } }, { employee: { mobile: { contains: q.search } } },
    ] } : {}),
    ...(q.status === "ACTIVE" || q.status === "INACTIVE" ? { status: q.status } : {}),
    ...(q.type === "SR" || q.type === "DSR" ? { type: q.type } : {}),
  };
  const orderBy: Prisma.SalesRepresentativeOrderByWithRelationInput =
    q.sort === "code" ? { code: q.dir } : q.sort === "type" ? { type: q.dir } : { employee: { name: q.sort === "name" ? q.dir : "asc" } };
  const [rows, total] = await Promise.all([
    prisma.salesRepresentative.findMany({ where, orderBy, include: { employee: { select: { name: true, mobile: true } } }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.salesRepresentative.count({ where }),
  ]);
  return { rows: rows.map(view), total };
}

export async function allReps() {
  const rows = await prisma.salesRepresentative.findMany({ include: { employee: { select: { name: true, mobile: true } } }, orderBy: { employee: { name: "asc" } } });
  return rows.map(view);
}

async function assertMobileFree(db: Db, mobile: string, selfEmployeeId?: string) {
  const dup = await db.salesRepresentative.findFirst({
    where: { employee: { mobile, ...(selfEmployeeId ? { NOT: { id: selfEmployeeId } } : {}) } },
    include: { employee: { select: { name: true } } },
  });
  if (dup) throw fieldError("mobile", `${dup.employee.name} (${dup.code}) already uses this mobile number`);
}

export async function createRep(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(repSchema, raw);
  return withTx(async (tx) => {
    await assertMobileFree(tx, v.mobile);
    const empCode = await nextCode(tx, "employee_code_seq", "EMP", async (c) => !!(await tx.employee.findUnique({ where: { code: c } })));
    const code = await nextCode(tx, "rep_code_seq", v.type, async (c) => !!(await tx.salesRepresentative.findUnique({ where: { code: c } })));
    const employee = await tx.employee.create({ data: { code: empCode, name: v.name, mobile: v.mobile, designation: DESIGNATION[v.type], status: v.status } });
    const rep = await tx.salesRepresentative.create({ data: { code, type: v.type, employeeId: employee.id, status: v.status } });
    const after = { id: rep.id, code, type: v.type, name: v.name, mobile: v.mobile, status: v.status };
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "SalesRepresentative", entityId: rep.id, after, ...meta });
    return after;
  });
}

/** Edit name, type, mobile and status (deactivate / reactivate) — all `sr:EDIT`. Never deleted. */
export async function updateRep(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(repSchema, raw);
  return withTx(async (tx) => {
    const rep = await tx.salesRepresentative.findUnique({ where: { id }, include: { employee: true } });
    if (!rep) throw notFound("SR/DSR");
    await assertMobileFree(tx, v.mobile, rep.employeeId);
    const before = { code: rep.code, type: rep.type, name: rep.employee.name, mobile: rep.employee.mobile, status: rep.status };
    await tx.employee.update({ where: { id: rep.employeeId }, data: { name: v.name, mobile: v.mobile, designation: DESIGNATION[v.type], status: v.status } });
    await tx.salesRepresentative.update({ where: { id }, data: { type: v.type, status: v.status } });
    const after = { code: rep.code, type: v.type, name: v.name, mobile: v.mobile, status: v.status };
    const action = before.status !== v.status ? (v.status === "ACTIVE" ? "ACTIVATE" : "DEACTIVATE") : "UPDATE";
    await audit(tx, { userId: actor.user.id, action, entity: "SalesRepresentative", entityId: id, before, after, ...meta });
    return { id, ...after };
  });
}

/** Who may pick an SR/DSR on a document: the SR list itself, or anyone entering orders, invoices or collections. */
export function canPickRep(auth: AuthContext) {
  return can(auth, "sr", "VIEW") || can(auth, "orders", "CREATE") || can(auth, "orders", "EDIT") || can(auth, "sales", "CREATE") || can(auth, "sales", "EDIT") || can(auth, "sales", "POST");
}

export type RepOption = { id: string; code: string; name: string; type: string };

/** Active SR/DSRs for new documents; `keep` adds the ones already on a document even if inactive. */
export async function repOptions(keep: (string | null | undefined)[] = []): Promise<RepOption[]> {
  const ids = keep.filter((x): x is string => !!x);
  const rows = await prisma.salesRepresentative.findMany({
    where: { OR: [{ status: "ACTIVE" }, ...(ids.length ? [{ id: { in: ids } }] : [])] },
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
