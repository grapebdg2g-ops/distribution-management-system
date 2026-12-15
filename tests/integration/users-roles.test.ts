import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createUser, updateUser, resetUserPassword, unlockUser, forceLogout } from "@/server/modules/users/service";
import { createRole, updateRole, deleteRole } from "@/server/modules/roles/service";
import { validateSession, can } from "@/server/auth/session";
import { freshDb, meta, superAdmin, userWithRole } from "../helpers";

let roles: Record<string, string>;

beforeEach(async () => {
  await freshDb();
  roles = Object.fromEntries((await prisma.role.findMany()).map((r) => [r.code, r.id]));
});

describe("user management", () => {
  it("creates users with validated input and writes an audit entry", async () => {
    const sa = await superAdmin();
    const u = await createUser(sa.auth, { username: "Accounts.1", fullName: "Nasrin Akter", email: "NASRIN@example.com", mobile: "01712345678", roleId: roles.ACCOUNTANT, password: "Welcome12345" }, meta);
    expect(u.username).toBe("accounts.1");
    expect(u.email).toBe("nasrin@example.com");
    expect(u.mustChangePassword).toBe(true);
    expect(await prisma.auditLog.count({ where: { entity: "User", entityId: u.id, action: "CREATE" } })).toBe(1);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { entityId: u.id } });
    expect(JSON.stringify(log.after)).not.toContain("argon2"); // secrets never logged
  });

  it("rejects invalid input and duplicates", async () => {
    const sa = await superAdmin();
    await expect(createUser(sa.auth, { username: "x", fullName: "A", roleId: roles.ADMIN, password: "short" }, meta)).rejects.toThrow();
    await expect(createUser(sa.auth, { username: "good", fullName: "Good", mobile: "12345", roleId: roles.ADMIN, password: "Password1234" }, meta)).rejects.toThrow(/mobile/i);
    await createUser(sa.auth, { username: "dup", fullName: "Dup", roleId: roles.ADMIN, password: "Password1234" }, meta);
    await expect(createUser(sa.auth, { username: "dup", fullName: "Dup", roleId: roles.ADMIN, password: "Password1234" }, meta)).rejects.toMatchObject({ code: "P2002" });
  });

  it("only a Super Admin can create or edit Super Admin accounts", async () => {
    const admin = await userWithRole("ADMIN");
    await expect(createUser(admin.auth, { username: "sa2", fullName: "SA Two", roleId: roles.SUPER_ADMIN, password: "Password1234" }, meta)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const sa = await prisma.user.findUniqueOrThrow({ where: { username: "superadmin" } });
    await expect(updateUser(admin.auth, sa.id, { fullName: "Hacked" }, meta)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(resetUserPassword(admin.auth, sa.id, { password: "Password1234" }, meta)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("keeps at least one active Super Admin and blocks self-deactivation", async () => {
    const sa = await superAdmin();
    await expect(updateUser(sa.auth, sa.user.id, { status: "INACTIVE" }, meta)).rejects.toThrow(/own account/);
    const sa2 = await createUser(sa.auth, { username: "sa2", fullName: "SA Two", roleId: roles.SUPER_ADMIN, password: "Password1234" }, meta);
    await updateUser(sa.auth, sa2.id, { status: "INACTIVE" }, meta); // fine: another remains
    const second = await prisma.user.update({ where: { id: sa2.id }, data: { status: "ACTIVE" } });
    const sa2ctx = (await userWithRole("SUPER_ADMIN")).auth; // a third super admin acting
    await updateUser(sa2ctx, second.id, { roleId: roles.ADMIN }, meta);
    await updateUser(sa2ctx, sa.user.id, { roleId: roles.ADMIN }, meta);
    await expect(updateUser(sa2ctx, sa2ctx.user.id, { status: "INACTIVE" }, meta)).rejects.toThrow(/own account/);
  });

  it("deactivation and password reset revoke sessions; unlock clears lockout", async () => {
    const sa = await superAdmin();
    const m = await userWithRole("MANAGER");
    await resetUserPassword(sa.auth, m.user.id, { password: "Reset123456" }, meta);
    expect(await validateSession(prisma, m.token)).toBeNull();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: m.user.id } })).mustChangePassword).toBe(true);

    const m2 = await userWithRole("MANAGER");
    await updateUser(sa.auth, m2.user.id, { status: "INACTIVE" }, meta);
    expect(await validateSession(prisma, m2.token)).toBeNull();

    await prisma.user.update({ where: { id: m2.user.id }, data: { lockedUntil: new Date(Date.now() + 3600_000), failedLoginCount: 3 } });
    await unlockUser(sa.auth, m2.user.id, meta);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: m2.user.id } })).lockedUntil).toBeNull();

    const m3 = await userWithRole("MANAGER");
    await forceLogout(sa.auth, m3.user.id, meta);
    expect(await validateSession(prisma, m3.token)).toBeNull();
  });
});

describe("roles & permissions", () => {
  it("creates a custom role, edits it and permissions apply on the next request", async () => {
    const sa = await superAdmin();
    const role = await createRole(sa.auth, { name: "Delivery Supervisor", description: "Warehouse delivery", permissions: ["dashboard:VIEW", "orders:VIEW"] }, meta);
    expect(role.code).toBe("DELIVERY_SUPERVISOR");
    const u = await createUser(sa.auth, { username: "delivery", fullName: "Delivery Man", roleId: role.id, password: "Password1234", mustChangePassword: false }, meta);
    const { createSession } = await import("@/server/auth/session");
    const s = await createSession(prisma, u.id, {});
    expect(can((await validateSession(prisma, s.token))!, "sales", "VIEW")).toBe(false);
    await updateRole(sa.auth, role.id, { name: "Delivery Supervisor", permissions: ["dashboard:VIEW", "orders:VIEW", "sales:VIEW"] }, meta);
    expect(can((await validateSession(prisma, s.token))!, "sales", "VIEW")).toBe(true);
  });

  it("protects the Super Admin role and system roles", async () => {
    const sa = await superAdmin();
    await expect(updateRole(sa.auth, roles.SUPER_ADMIN, { name: "Super Admin", permissions: [] }, meta)).rejects.toThrow(/cannot be edited/);
    await expect(deleteRole(sa.auth, roles.MANAGER, meta)).rejects.toThrow(/cannot be deleted/);
    await expect(createRole(sa.auth, { name: "Bad", permissions: ["dashboard:DELETE"] }, meta)).rejects.toThrow(/Unknown permission/);
  });

  it("refuses to delete a role that still has users", async () => {
    const sa = await superAdmin();
    const role = await createRole(sa.auth, { name: "Temp", permissions: [] }, meta);
    await createUser(sa.auth, { username: "temp", fullName: "Temp User", roleId: role.id, password: "Password1234" }, meta);
    await expect(deleteRole(sa.auth, role.id, meta)).rejects.toThrow(/Reassign/);
  });

  it("an admin cannot remove role management from their own role", async () => {
    const admin = await userWithRole("ADMIN");
    await expect(updateRole(admin.auth, roles.ADMIN, { name: "Admin", permissions: ["dashboard:VIEW"] }, meta)).rejects.toThrow(/own role/);
  });
});
