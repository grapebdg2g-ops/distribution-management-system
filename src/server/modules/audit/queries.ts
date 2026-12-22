import "server-only";
import { prisma } from "../../db";
import { isValidISODate, isoToDbDate } from "@/lib/dates";
import type { ListQuery } from "../../http/handler";
import type { AuthContext } from "../../auth/session";
import { SALARY_AUDIT_ENTITIES, SALARY_RESTRICTED, salaryEntryIds, seesSalary } from "../salary/masking";

export function range(from?: string, to?: string) {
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

export async function listAuditLogs(viewer: AuthContext, q: ListQuery & { entity?: string; action?: string; userId?: string; from?: string; to?: string }) {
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
  return { rows: await maskSalaryAudit(viewer, rows), total };
}

/**
 * Phase 5 Step 6e (plan §4.4; S11, OD-13): for a viewer without salary:VIEW, a salary audit entry — a salary entity,
 * or a JournalEntry entry about a salary journal (dms_is_salary_entry) — keeps its time, user, action, entity type
 * and IP; its record id and before / after become `Salary — restricted`. Entries are never hidden or removed.
 */
async function maskSalaryAudit<R extends { entity: string; entityId: string | null; before: unknown; after: unknown }>(viewer: AuthContext, rows: R[]): Promise<R[]> {
  if (seesSalary(viewer)) return rows;
  const journals = await salaryEntryIds(rows.filter((r) => r.entity === "JournalEntry" && r.entityId).map((r) => r.entityId!));
  return rows.map((r) => (SALARY_AUDIT_ENTITIES.includes(r.entity) || (r.entity === "JournalEntry" && r.entityId && journals.has(r.entityId))
    ? { ...r, entityId: SALARY_RESTRICTED, before: r.before == null ? null : SALARY_RESTRICTED, after: r.after == null ? null : SALARY_RESTRICTED }
    : r));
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
