import "server-only";
import { prisma, withTx, Prisma } from "../../db";
import { AppError, notFound } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { areaSchema } from "@/lib/validation/customers";
import { areaNameKey } from "@/lib/areas";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * Managed areas (P5-Q3, B1: changed with sr:EDIT). Names are unique ignoring case and spacing. An inactive
 * area cannot be given to a new rep or customer (database rule); areas are never deleted.
 */
export async function listAreas(q: ListQuery & { status?: string }) {
  const where: Prisma.AreaWhereInput = {
    ...(q.search ? { OR: [{ name: { contains: q.search, mode: "insensitive" } }, { description: { contains: q.search, mode: "insensitive" } }] } : {}),
    ...(q.status === "ACTIVE" || q.status === "INACTIVE" ? { status: q.status } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.area.findMany({ where, include: { _count: { select: { reps: true, customers: true } } }, orderBy: { name: "asc" }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.area.count({ where }),
  ]);
  return { rows: rows.map(({ _count, ...a }) => ({ ...a, reps: _count.reps, customers: _count.customers })), total };
}

export type AreaOption = { id: string; name: string; status: string };

/** Active areas, plus `keep` (an area already held by the record being edited, even if inactive). */
export async function areaChoices(keep: (string | null | undefined)[] = []): Promise<AreaOption[]> {
  const ids = keep.filter((x): x is string => !!x);
  return prisma.area.findMany({
    where: { OR: [{ status: "ACTIVE" }, ...(ids.length ? [{ id: { in: ids } }] : [])] },
    select: { id: true, name: true, status: true }, orderBy: { name: "asc" },
  });
}

function duplicate(name: string) {
  return new AppError("VALIDATION_ERROR", `An area named "${name}" already exists`, { fieldErrors: { name: [`An area named "${name}" already exists`] } });
}

export async function createArea(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(areaSchema, raw);
  const nameKey = areaNameKey(v.name);
  return withTx(async (tx) => {
    const dup = await tx.area.findUnique({ where: { nameKey } });
    if (dup) throw duplicate(dup.name);
    const a = await tx.area.create({ data: { name: v.name.trim().replace(/\s+/g, " "), nameKey, description: v.description } });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "Area", entityId: a.id, after: a, ...meta });
    return a;
  });
}

export async function updateArea(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(areaSchema, raw);
  const nameKey = areaNameKey(v.name);
  return withTx(async (tx) => {
    const before = await tx.area.findUnique({ where: { id } });
    if (!before) throw notFound("Area");
    const dup = await tx.area.findFirst({ where: { nameKey, NOT: { id } } });
    if (dup) throw duplicate(dup.name);
    const after = await tx.area.update({ where: { id }, data: { name: v.name.trim().replace(/\s+/g, " "), nameKey, description: v.description } });
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "Area", entityId: id, before, after, ...meta });
    return after;
  });
}

/** Activate / deactivate. Reps and customers already in the area keep it (history). */
export async function setAreaStatus(actor: AuthContext, id: string, status: "ACTIVE" | "INACTIVE", meta: Meta) {
  return withTx(async (tx) => {
    const before = await tx.area.findUnique({ where: { id } });
    if (!before) throw notFound("Area");
    if (before.status === status) return before;
    const after = await tx.area.update({ where: { id }, data: { status } });
    await audit(tx, { userId: actor.user.id, action: status === "ACTIVE" ? "ACTIVATE" : "DEACTIVATE", entity: "Area", entityId: id, before: { status: before.status }, after: { status }, ...meta });
    return after;
  });
}
