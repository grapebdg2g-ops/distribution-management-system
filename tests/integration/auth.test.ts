import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { login, changeOwnPassword } from "@/server/auth/service";
import { validateSession, can } from "@/server/auth/session";
import { ADMIN_PASSWORD, freshDb, userWithRole } from "../helpers";

const meta = { ip: "10.0.0.1", userAgent: "vitest" };

beforeEach(async () => {
  await freshDb();
});

describe("authentication", () => {
  it("logs in the seeded super admin, records history, forces a password change", async () => {
    const s = await login(prisma, { username: "SuperAdmin ", password: ADMIN_PASSWORD }, meta);
    expect(s.user.mustChangePassword).toBe(true);
    const ctx = await validateSession(prisma, s.token);
    expect(ctx?.isSuperAdmin).toBe(true);
    expect(ctx?.user.roleCode).toBe("SUPER_ADMIN");
    const hist = await prisma.loginHistory.findFirstOrThrow({ where: { username: "superadmin" } });
    expect(hist.success).toBe(true);
    // Only the hash of the token is stored.
    expect(await prisma.session.count({ where: { tokenHash: s.token } })).toBe(0);
  });

  it("stores passwords as argon2id hashes", async () => {
    const u = await prisma.user.findUniqueOrThrow({ where: { username: "superadmin" } });
    expect(u.passwordHash.startsWith("$argon2id$")).toBe(true);
  });

  it("rejects wrong passwords and unknown users with the same message", async () => {
    await expect(login(prisma, { username: "superadmin", password: "wrong-password1" }, meta)).rejects.toMatchObject({ code: "INVALID_CREDENTIALS", message: "Invalid username or password" });
    await expect(login(prisma, { username: "nobody", password: "wrong-password1" }, meta)).rejects.toMatchObject({ code: "INVALID_CREDENTIALS", message: "Invalid username or password" });
  });

  it("locks the account after 5 failed attempts", async () => {
    for (let i = 0; i < 4; i++) await expect(login(prisma, { username: "superadmin", password: "bad-pass-123" }, meta)).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    await expect(login(prisma, { username: "superadmin", password: "bad-pass-123" }, meta)).rejects.toMatchObject({ code: "ACCOUNT_LOCKED" });
    // Even the right password is refused while locked.
    await expect(login(prisma, { username: "superadmin", password: ADMIN_PASSWORD }, meta)).rejects.toMatchObject({ code: "ACCOUNT_LOCKED" });
    const u = await prisma.user.findUniqueOrThrow({ where: { username: "superadmin" } });
    expect(u.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
  });

  it("rate-limits login attempts per IP", async () => {
    const ipMeta = { ip: "10.9.9.9", userAgent: "x" };
    for (let i = 0; i < 30; i++) await login(prisma, { username: `ghost${i}`, password: "whatever-123" }, ipMeta).catch(() => undefined);
    await expect(login(prisma, { username: "superadmin", password: ADMIN_PASSWORD }, ipMeta)).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });

  it("refuses inactive users", async () => {
    const { user } = await userWithRole("MANAGER", { password: "Manager12345" });
    await prisma.user.update({ where: { id: user.id }, data: { status: "INACTIVE" } });
    await expect(login(prisma, { username: user.username, password: "Manager12345" }, meta)).rejects.toMatchObject({ code: "ACCOUNT_INACTIVE" });
  });

  it("expires idle, absolute-expired and revoked sessions", async () => {
    const { token, auth } = await userWithRole("ACCOUNTANT");
    expect(await validateSession(prisma, token)).not.toBeNull();
    await prisma.session.update({ where: { id: auth.sessionId }, data: { lastSeenAt: new Date(Date.now() - 31 * 60_000) } });
    expect(await validateSession(prisma, token)).toBeNull();

    const b = await userWithRole("ACCOUNTANT");
    await prisma.session.update({ where: { id: b.auth.sessionId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await validateSession(prisma, b.token)).toBeNull();

    const c = await userWithRole("ACCOUNTANT");
    await prisma.session.update({ where: { id: c.auth.sessionId }, data: { revokedAt: new Date() } });
    expect(await validateSession(prisma, c.token)).toBeNull();
    expect(await validateSession(prisma, "garbage")).toBeNull();
  });

  it("changing password enforces policy and signs out other sessions", async () => {
    const a = await userWithRole("MANAGER", { password: "OldPassword1" });
    const other = await login(prisma, { username: a.user.username, password: "OldPassword1" }, meta);
    await expect(changeOwnPassword(prisma, a.auth, { currentPassword: "nope", newPassword: "NewPassword9" }, meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(changeOwnPassword(prisma, a.auth, { currentPassword: "OldPassword1", newPassword: "short1" }, meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await changeOwnPassword(prisma, a.auth, { currentPassword: "OldPassword1", newPassword: "NewPassword9" }, meta);
    expect(await validateSession(prisma, a.token)).not.toBeNull(); // current session kept
    expect(await validateSession(prisma, other.token)).toBeNull(); // other device signed out
    await expect(login(prisma, { username: a.user.username, password: "NewPassword9" }, meta)).resolves.toBeTruthy();
  });
});

describe("role-based permissions from the seeded matrix", () => {
  it("applies the default matrix", async () => {
    const acc = (await userWithRole("ACCOUNTANT")).auth;
    const rep = (await userWithRole("SALES_REPRESENTATIVE")).auth;
    const deo = (await userWithRole("DATA_ENTRY_OPERATOR")).auth;
    const admin = (await userWithRole("ADMIN")).auth;
    expect(can(acc, "accounting", "POST")).toBe(true);
    expect(can(acc, "users", "CREATE")).toBe(false);
    expect(can(rep, "orders", "CREATE")).toBe(true);
    expect(can(rep, "accounting", "VIEW")).toBe(false);
    expect(can(deo, "sales", "CREATE")).toBe(true);
    expect(can(deo, "sales", "POST")).toBe(false);
    expect(can(admin, "settings", "APPROVE")).toBe(true);
    expect(can(acc, "settings", "APPROVE")).toBe(false);
  });

  it("seed is idempotent and does not overwrite edited roles", async () => {
    const { runSeed } = await import("../../prisma/seed/run");
    const role = await prisma.role.findUniqueOrThrow({ where: { code: "MANAGER" } });
    await prisma.rolePermission.deleteMany({ where: { roleId: role.id } });
    await runSeed(prisma, { adminUsername: "superadmin", adminPassword: ADMIN_PASSWORD, adminFullName: "x", companyName: "x", fyStartISO: "2026-07-01" });
    expect(await prisma.rolePermission.count({ where: { roleId: role.id } })).toBe(0);
    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.chartOfAccount.count()).toBe(48); // 46 + Phase 5 SR/DSR Cash Shortage Write-off (B7) + Step 6 2410 Salaries Payable (Payroll)
    expect(await prisma.company.count()).toBe(1);
  });
});
