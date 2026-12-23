import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Db } from "../db";
import { SUPER_ADMIN, type Action, type Module, type PermissionKey, permKey } from "@/lib/permissions";

export const SESSION_COOKIE = "dms_session";
export const CSRF_COOKIE = "dms_csrf";
export const CSRF_HEADER = "x-csrf-token";

const idleMinutes = () => Number(process.env.SESSION_IDLE_MINUTES ?? 30);
const absoluteHours = () => Number(process.env.SESSION_ABSOLUTE_HOURS ?? 12);

export interface SessionUser {
  id: string;
  username: string;
  fullName: string;
  email: string | null;
  roleId: string;
  roleCode: string;
  roleName: string;
  mustChangePassword: boolean;
  employeeId: string | null;
}

export interface AuthContext {
  sessionId: string;
  csrfToken: string;
  user: SessionUser;
  permissions: Set<PermissionKey>;
  isSuperAdmin: boolean;
  /**
   * Phase 5 (P5-Q5): the SR/DSR this account is linked to (users.employeeId = the rep's employee), making it an
   * SR self-service account scoped to that rep's assigned customers. Null for every other account and always
   * null for Super Admin.
   */
  selfServiceRepId: string | null;
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const randomToken = () => randomBytes(32).toString("base64url");

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function cookieOptions(expires?: Date) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    ...(expires ? { expires } : {}),
  };
}

export async function createSession(db: Db, userId: string, meta: { ip?: string | null; userAgent?: string | null }) {
  const token = randomToken();
  const csrfToken = randomToken();
  const expiresAt = new Date(Date.now() + absoluteHours() * 3600_000);
  const s = await db.session.create({
    data: { tokenHash: sha256(token), csrfToken, userId, ip: meta.ip ?? null, userAgent: meta.userAgent?.slice(0, 300) ?? null, expiresAt },
  });
  return { token, csrfToken, expiresAt, sessionId: s.id };
}

/** Validate an opaque session token. Returns null if missing, expired (idle/absolute), revoked or user inactive. */
export async function validateSession(db: Db, token: string | undefined | null): Promise<AuthContext | null> {
  if (!token || token.length > 200) return null;
  const s = await db.session.findUnique({
    where: { tokenHash: sha256(token) },
    include: { user: { include: { role: { include: { permissions: { include: { permission: true } } } }, employee: { select: { salesRep: { select: { id: true } } } } } } },
  });
  if (!s || s.revokedAt) return null;
  const now = Date.now();
  if (s.expiresAt.getTime() <= now) return null;
  if (s.lastSeenAt.getTime() + idleMinutes() * 60_000 <= now) return null;
  const u = s.user;
  if (u.status !== "ACTIVE") return null;
  if (u.lockedUntil && u.lockedUntil.getTime() > now) return null;

  // Sliding idle window; throttled to one write per minute.
  if (now - s.lastSeenAt.getTime() > 60_000) {
    await db.session.update({ where: { id: s.id }, data: { lastSeenAt: new Date(now) } });
  }

  const isSuperAdmin = u.role.code === SUPER_ADMIN;
  const permissions = new Set<PermissionKey>(
    u.role.permissions.map((rp) => permKey(rp.permission.module as Module, rp.permission.action as Action)),
  );
  return {
    sessionId: s.id,
    csrfToken: s.csrfToken,
    isSuperAdmin,
    permissions,
    selfServiceRepId: isSuperAdmin ? null : (u.employee?.salesRep?.id ?? null),
    user: {
      id: u.id,
      username: u.username,
      fullName: u.fullName,
      email: u.email,
      roleId: u.roleId,
      roleCode: u.role.code,
      roleName: u.role.name,
      mustChangePassword: u.mustChangePassword,
      employeeId: u.employeeId,
    },
  };
}

export async function revokeSession(db: Db, sessionId: string) {
  await db.session.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: new Date() } });
}

export async function revokeAllSessions(db: Db, userId: string, exceptSessionId?: string) {
  await db.session.updateMany({
    where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
    data: { revokedAt: new Date() },
  });
}

/** Super Admin implicitly holds every permission. */
export function can(ctx: Pick<AuthContext, "permissions" | "isSuperAdmin">, module: Module, action: Action): boolean {
  return ctx.isSuperAdmin || ctx.permissions.has(permKey(module, action));
}
