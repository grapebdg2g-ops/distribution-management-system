import "server-only";
import { z } from "zod";
import { prisma, withTx, Prisma, type Db } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { hashPassword } from "../../auth/password";
import { revokeAllSessions, type AuthContext } from "../../auth/session";
import { SUPER_ADMIN } from "@/lib/permissions";
import { createUserSchema, resetPasswordSchema, updateUserSchema } from "@/lib/validation/users";
import type { ListQuery } from "../../http/handler";

type Meta = { ip?: string | null; requestId?: string | null };

const publicUser = {
  id: true, username: true, fullName: true, email: true, mobile: true, status: true, roleId: true,
  mustChangePassword: true, lastLoginAt: true, lockedUntil: true, createdAt: true,
  role: { select: { id: true, code: true, name: true } },
} as const;

const SORTS = { username: "username", fullName: "fullName", lastLoginAt: "lastLoginAt", createdAt: "createdAt" } as const;

export async function listUsers(q: ListQuery & { status?: string; roleId?: string }) {
  const where: Prisma.UserWhereInput = {
    ...(q.search ? { OR: [
      { username: { contains: q.search, mode: "insensitive" as const } },
      { fullName: { contains: q.search, mode: "insensitive" as const } },
      { email: { contains: q.search, mode: "insensitive" as const } },
      { mobile: { contains: q.search } },
    ] } : {}),
    ...(q.status === "ACTIVE" || q.status === "INACTIVE" ? { status: q.status as "ACTIVE" | "INACTIVE" } : {}),
    ...(q.roleId ? { roleId: q.roleId } : {}),
  };
  const sortField = SORTS[(q.sort ?? "createdAt") as keyof typeof SORTS] ?? "createdAt";
  const [rows, total] = await Promise.all([
    prisma.user.findMany({ where, select: publicUser, orderBy: { [sortField]: q.dir }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.user.count({ where }),
  ]);
  const now = Date.now();
  return { rows: rows.map((u) => ({ ...u, isLocked: !!u.lockedUntil && u.lockedUntil.getTime() > now })), total };
}

export async function getUser(id: string) {
  const u = await prisma.user.findUnique({ where: { id }, select: publicUser });
  if (!u) throw notFound("User");
  return u;
}

async function roleOf(db: Db, roleId: string) {
  const role = await db.role.findUnique({ where: { id: roleId } });
  if (!role) throw new AppError("VALIDATION_ERROR", "Selected role does not exist", { fieldErrors: { roleId: ["Selected role does not exist"] } });
  return role;
}

async function activeSuperAdminCount(db: Db) {
  return db.user.count({ where: { status: "ACTIVE", role: { code: SUPER_ADMIN } } });
}

/** Only a Super Admin may create, edit or promote Super Admin accounts. */
function guardSuperAdminTarget(actor: AuthContext, targetRoleCode: string) {
  if (targetRoleCode === SUPER_ADMIN && !actor.isSuperAdmin) throw forbidden("Only a Super Admin can manage Super Admin accounts");
}

export async function createUser(actor: AuthContext, input: z.input<typeof createUserSchema>, meta: Meta) {
  const data = createUserSchema.parse(input);
  return withTx(async (tx) => {
    const role = await roleOf(tx, data.roleId);
    guardSuperAdminTarget(actor, role.code);
    const user = await tx.user.create({
      data: {
        username: data.username, fullName: data.fullName, email: data.email, mobile: data.mobile, roleId: role.id,
        passwordHash: await hashPassword(data.password), mustChangePassword: data.mustChangePassword,
      },
      select: publicUser,
    });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "User", entityId: user.id, after: user, ...meta });
    return user;
  });
}

export async function updateUser(actor: AuthContext, id: string, input: z.input<typeof updateUserSchema>, meta: Meta) {
  const data = updateUserSchema.parse(input);
  return withTx(async (tx) => {
    const before = await tx.user.findUnique({ where: { id }, select: publicUser });
    if (!before) throw notFound("User");
    guardSuperAdminTarget(actor, before.role.code);
    let newRoleCode = before.role.code;
    if (data.roleId && data.roleId !== before.roleId) {
      const r = await roleOf(tx, data.roleId);
      guardSuperAdminTarget(actor, r.code);
      newRoleCode = r.code;
    }
    if (id === actor.user.id && data.status === "INACTIVE") throw rule("You cannot deactivate your own account");
    if (id === actor.user.id && data.roleId && data.roleId !== before.roleId) throw rule("You cannot change your own role");
    const losesSuperAdmin = before.role.code === SUPER_ADMIN && before.status === "ACTIVE" && (newRoleCode !== SUPER_ADMIN || data.status === "INACTIVE");
    if (losesSuperAdmin && (await activeSuperAdminCount(tx)) <= 1) throw rule("At least one active Super Admin must remain");

    const after = await tx.user.update({
      where: { id },
      data: {
        ...(data.fullName !== undefined ? { fullName: data.fullName } : {}),
        ...(input.email !== undefined ? { email: data.email } : {}),
        ...(input.mobile !== undefined ? { mobile: data.mobile } : {}),
        ...(data.roleId ? { roleId: data.roleId } : {}),
        ...(data.status ? { status: data.status } : {}),
      },
      select: publicUser,
    });
    if (data.status === "INACTIVE" || (data.roleId && data.roleId !== before.roleId)) await revokeAllSessions(tx, id);
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "User", entityId: id, before, after, ...meta });
    return after;
  });
}

export async function resetUserPassword(actor: AuthContext, id: string, input: z.input<typeof resetPasswordSchema>, meta: Meta) {
  const { password } = resetPasswordSchema.parse(input);
  return withTx(async (tx) => {
    const target = await tx.user.findUnique({ where: { id }, include: { role: true } });
    if (!target) throw notFound("User");
    guardSuperAdminTarget(actor, target.role.code);
    await tx.user.update({
      where: { id },
      data: { passwordHash: await hashPassword(password), mustChangePassword: true, failedLoginCount: 0, lockedUntil: null, passwordChangedAt: new Date() },
    });
    await revokeAllSessions(tx, id);
    await audit(tx, { userId: actor.user.id, action: "RESET_PASSWORD", entity: "User", entityId: id, ...meta });
    return { id };
  });
}

export async function unlockUser(actor: AuthContext, id: string, meta: Meta) {
  return withTx(async (tx) => {
    const target = await tx.user.findUnique({ where: { id }, include: { role: true } });
    if (!target) throw notFound("User");
    guardSuperAdminTarget(actor, target.role.code);
    await tx.user.update({ where: { id }, data: { failedLoginCount: 0, lockedUntil: null } });
    await audit(tx, { userId: actor.user.id, action: "UNLOCK", entity: "User", entityId: id, ...meta });
    return { id };
  });
}

export async function forceLogout(actor: AuthContext, id: string, meta: Meta) {
  return withTx(async (tx) => {
    const target = await tx.user.findUnique({ where: { id }, include: { role: true } });
    if (!target) throw notFound("User");
    guardSuperAdminTarget(actor, target.role.code);
    await revokeAllSessions(tx, id, id === actor.user.id ? actor.sessionId : undefined);
    await audit(tx, { userId: actor.user.id, action: "FORCE_LOGOUT", entity: "User", entityId: id, ...meta });
    return { id };
  });
}

export async function listSessions(userId: string) {
  return prisma.session.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true, ip: true, userAgent: true, createdAt: true, lastSeenAt: true, expiresAt: true },
    orderBy: { lastSeenAt: "desc" },
  });
}
