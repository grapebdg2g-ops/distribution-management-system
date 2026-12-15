import "server-only";
import type { Db } from "../db";
import { AppError } from "../errors";
import { audit } from "../audit";
import { enforce, reset } from "./rate-limit";
import { fakeVerify, hashPassword, passwordPolicy, verifyPassword } from "./password";
import { createSession, revokeAllSessions, revokeSession, type AuthContext } from "./session";

const maxFailures = () => Number(process.env.LOGIN_MAX_FAILURES ?? 5);
const lockMinutes = () => Number(process.env.LOGIN_LOCK_MINUTES ?? 15);

export interface RequestMeta {
  ip?: string | null;
  userAgent?: string | null;
}

async function record(db: Db, username: string, success: boolean, reason: string | null, meta: RequestMeta, userId?: string) {
  await db.loginHistory.create({
    data: { username: username.slice(0, 100), success, reason, ip: meta.ip ?? null, userAgent: meta.userAgent?.slice(0, 300) ?? null, userId: userId ?? null },
  });
}

export async function login(db: Db, input: { username: string; password: string }, meta: RequestMeta) {
  const username = input.username.trim().toLowerCase();
  // Rate limits: per IP and per username (15 minute windows).
  await enforce(db, `login:ip:${meta.ip ?? "unknown"}`, 30, 900);
  await enforce(db, `login:user:${username}`, 10, 900);

  const user = await db.user.findFirst({
    where: { OR: [{ username }, { email: username }] },
  });

  if (!user) {
    await fakeVerify(input.password);
    await record(db, username, false, "UNKNOWN_USER", meta);
    throw new AppError("INVALID_CREDENTIALS", "Invalid username or password");
  }

  const now = new Date();
  if (user.lockedUntil && user.lockedUntil > now) {
    await record(db, username, false, "LOCKED", meta, user.id);
    throw new AppError("ACCOUNT_LOCKED", `Account is locked until ${user.lockedUntil.toISOString()}. Try again later or ask an administrator to unlock it.`);
  }

  const ok = await verifyPassword(user.passwordHash, input.password);
  if (!ok) {
    const failures = user.failedLoginCount + 1;
    const lock = failures >= maxFailures();
    await db.user.update({
      where: { id: user.id },
      data: lock
        ? { failedLoginCount: 0, lockedUntil: new Date(now.getTime() + lockMinutes() * 60_000) }
        : { failedLoginCount: failures },
    });
    await record(db, username, false, lock ? "BAD_PASSWORD_LOCKED" : "BAD_PASSWORD", meta, user.id);
    if (lock) throw new AppError("ACCOUNT_LOCKED", `Too many failed attempts. Account locked for ${lockMinutes()} minutes.`);
    throw new AppError("INVALID_CREDENTIALS", "Invalid username or password");
  }

  if (user.status !== "ACTIVE") {
    await record(db, username, false, "INACTIVE", meta, user.id);
    throw new AppError("ACCOUNT_INACTIVE", "This account is not active. Contact an administrator.");
  }

  await db.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: now } });
  await reset(db, `login:user:${username}`);
  await record(db, username, true, null, meta, user.id);
  const session = await createSession(db, user.id, meta);
  return { ...session, user: { id: user.id, mustChangePassword: user.mustChangePassword } };
}

export async function logout(db: Db, ctx: AuthContext, meta: RequestMeta) {
  await revokeSession(db, ctx.sessionId);
  await audit(db, { userId: ctx.user.id, action: "LOGOUT", entity: "User", entityId: ctx.user.id, ip: meta.ip });
}

export async function changeOwnPassword(db: Db, ctx: AuthContext, input: { currentPassword: string; newPassword: string }, meta: RequestMeta) {
  await enforce(db, `pwchange:${ctx.user.id}`, 10, 900);
  const user = await db.user.findUniqueOrThrow({ where: { id: ctx.user.id } });
  if (!(await verifyPassword(user.passwordHash, input.currentPassword))) {
    throw new AppError("VALIDATION_ERROR", "Current password is incorrect", { fieldErrors: { currentPassword: ["Current password is incorrect"] } });
  }
  const parsed = passwordPolicy.safeParse(input.newPassword);
  if (!parsed.success) throw new AppError("VALIDATION_ERROR", parsed.error.issues[0].message, { fieldErrors: { newPassword: parsed.error.issues.map((i) => i.message) } });
  if (input.newPassword === input.currentPassword) {
    throw new AppError("VALIDATION_ERROR", "New password must be different", { fieldErrors: { newPassword: ["New password must be different"] } });
  }
  await db.user.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(input.newPassword), mustChangePassword: false, passwordChangedAt: new Date() },
  });
  await revokeAllSessions(db, user.id, ctx.sessionId); // sign out every other device
  await audit(db, { userId: user.id, action: "CHANGE_PASSWORD", entity: "User", entityId: user.id, ip: meta.ip });
}
