import "server-only";
import type { Db } from "./db";

export interface AuditInput {
  userId?: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
  requestId?: string | null;
}

const SECRET_KEYS = /password|passwordHash|token|secret|csrf/i;

/** Remove secrets and make values JSON-safe (Decimal/Date → string). */
export function sanitize(v: unknown): unknown {
  if (v === null || v === undefined) return v ?? null;
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(sanitize);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof (o as { toFixed?: unknown }).toFixed === "function" && typeof o.toString === "function" && "d" in o) {
      return o.toString(); // Decimal
    }
    return Object.fromEntries(
      Object.entries(o).filter(([k]) => !SECRET_KEYS.test(k)).map(([k, val]) => [k, sanitize(val)]),
    );
  }
  if (typeof v === "bigint") return v.toString();
  return v;
}

export async function audit(db: Db, a: AuditInput) {
  await db.auditLog.create({
    data: {
      userId: a.userId ?? null,
      action: a.action,
      entity: a.entity,
      entityId: a.entityId ?? null,
      before: a.before === undefined ? undefined : (sanitize(a.before) as object),
      after: a.after === undefined ? undefined : (sanitize(a.after) as object),
      ip: a.ip ?? null,
      requestId: a.requestId ?? null,
    },
  });
}
