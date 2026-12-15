import "server-only";
import { prisma } from "../../db";
import { isValidISODate, isoToDbDate } from "@/lib/dates";
import type { ListQuery } from "../../http/handler";

function range(from?: string, to?: string) {
  const r: { gte?: Date; lt?: Date } = {};
  if (from && isValidISODate(from)) r.gte = isoToDbDate(from);
  if (to && isValidISODate(to)) {
    const d = isoToDbDate(to);
    d.setUTCDate(d.getUTCDate() + 1);
    r.lt = d;
  }
  // Business dates are Dhaka (UTC+6): shift the window so a Dhaka day maps to its UTC interval.
  if (r.gte) r.gte = new Date(r.gte.getTime() - 6 * 3600_000);
  if (r.lt) r.lt = new Date(r.lt.getTime() - 6 * 3600_000);
  return Object.keys(r).length ? r : undefined;
}

export async function listAuditLogs(q: ListQuery & { entity?: string; action?: string; userId?: string; from?: string; to?: string }) {
  const where = {
    ...(q.entity ? { entity: q.entity } : {}),
    ...(q.action ? { action: q.action } : {}),
    ...(q.userId ? { userId: q.userId } : {}),
    ...(range(q.from, q.to) ? { createdAt: range(q.from, q.to) } : {}),
    ...(q.search ? { OR: [
      { entityId: { contains: q.search } },
      { user: { username: { contains: q.search, mode: "insensitive" as const } } },
      { entity: { contains: q.search, mode: "insensitive" as const } },
    ] } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.auditLog.findMany({
      where, orderBy: { createdAt: q.dir }, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
      include: { user: { select: { username: true, fullName: true } } },
    }),
    prisma.auditLog.count({ where }),
  ]);
  return { rows, total };
}

export async function auditFilterOptions() {
  const [entities, actions] = await Promise.all([
    prisma.auditLog.findMany({ distinct: ["entity"], select: { entity: true }, orderBy: { entity: "asc" } }),
    prisma.auditLog.findMany({ distinct: ["action"], select: { action: true }, orderBy: { action: "asc" } }),
  ]);
  return { entities: entities.map((e) => e.entity), actions: actions.map((a) => a.action) };
}

export async function listLoginHistory(q: ListQuery & { success?: string; from?: string; to?: string }) {
  const where = {
    ...(q.success === "true" ? { success: true } : q.success === "false" ? { success: false } : {}),
    ...(range(q.from, q.to) ? { createdAt: range(q.from, q.to) } : {}),
    ...(q.search ? { OR: [{ username: { contains: q.search, mode: "insensitive" as const } }, { ip: { contains: q.search } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.loginHistory.findMany({ where, orderBy: { createdAt: q.dir }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.loginHistory.count({ where }),
  ]);
  return { rows, total };
}
