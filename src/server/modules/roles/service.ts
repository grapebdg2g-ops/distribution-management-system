import "server-only";
import { z } from "zod";
import { prisma, withTx } from "../../db";
import { AppError, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import type { AuthContext } from "../../auth/session";
import { SUPER_ADMIN, isValidPermission } from "@/lib/permissions";
import { roleSchema } from "@/lib/validation/users";

type Meta = { ip?: string | null; requestId?: string | null };

export async function listRoles() {
  const roles = await prisma.role.findMany({
    orderBy: [{ isSystem: "desc" }, { name: "asc" }],
    include: { _count: { select: { users: true, permissions: true } } },
  });
  return roles.map((r) => ({
    id: r.id, code: r.code, name: r.name, description: r.description, isSystem: r.isSystem,
    userCount: r._count.users, permissionCount: r._count.permissions, locked: r.code === SUPER_ADMIN,
  }));
}

export async function getRole(id: string) {
  const role = await prisma.role.findUnique({ where: { id }, include: { permissions: { include: { permission: true } } } });
  if (!role) throw notFound("Role");
  return {
    id: role.id, code: role.code, name: role.name, description: role.description, isSystem: role.isSystem, locked: role.code === SUPER_ADMIN,
    permissions: role.permissions.map((p) => `${p.permission.module}:${p.permission.action}`),
  };
}

async function permissionIds(keys: string[]) {
  for (const k of keys) {
    const [m, a] = k.split(":");
    if (!isValidPermission(m, a)) throw new AppError("VALIDATION_ERROR", `Unknown permission ${k}`);
  }
  const perms = await prisma.permission.findMany();
  const map = new Map(perms.map((p) => [`${p.module}:${p.action}`, p.id]));
  return [...new Set(keys)].map((k) => map.get(k)!).filter(Boolean);
}

function codeFromName(name: string) {
  return name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "ROLE";
}

export async function createRole(actor: AuthContext, input: z.input<typeof roleSchema>, meta: Meta) {
  const data = roleSchema.parse(input);
  const ids = await permissionIds(data.permissions);
  return withTx(async (tx) => {
    let code = codeFromName(data.name);
    if (await tx.role.findUnique({ where: { code } })) code = `${code}_${Date.now().toString(36).toUpperCase()}`;
    const role = await tx.role.create({
      data: { code, name: data.name, description: data.description, permissions: { create: ids.map((permissionId) => ({ permissionId })) } },
    });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "Role", entityId: role.id, after: { ...data }, ...meta });
    return role;
  });
}

export async function updateRole(actor: AuthContext, id: string, input: z.input<typeof roleSchema>, meta: Meta) {
  const data = roleSchema.parse(input);
  const ids = await permissionIds(data.permissions);
  return withTx(async (tx) => {
    const before = await getRole(id);
    if (before.locked) throw rule("The Super Admin role always has every permission and cannot be edited");
    if (id === actor.user.roleId && !actor.isSuperAdmin) {
      // Prevent locking yourself out of role management.
      if (!data.permissions.includes("roles:EDIT")) throw rule("You cannot remove role-management permission from your own role");
    }
    await tx.rolePermission.deleteMany({ where: { roleId: id } });
    await tx.rolePermission.createMany({ data: ids.map((permissionId) => ({ roleId: id, permissionId })) });
    const role = await tx.role.update({ where: { id }, data: { name: data.name, description: data.description } });
    // Permissions are read per request, so active sessions pick changes up immediately; nothing to revoke.
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "Role", entityId: id, before, after: data, ...meta });
    return role;
  });
}

export async function deleteRole(actor: AuthContext, id: string, meta: Meta) {
  return withTx(async (tx) => {
    const role = await tx.role.findUnique({ where: { id }, include: { _count: { select: { users: true } } } });
    if (!role) throw notFound("Role");
    if (role.isSystem) throw rule("Default system roles cannot be deleted");
    if (role._count.users > 0) throw rule("Reassign this role's users before deleting it");
    await tx.role.delete({ where: { id } });
    await audit(tx, { userId: actor.user.id, action: "DELETE", entity: "Role", entityId: id, before: { code: role.code, name: role.name }, ...meta });
    return { id };
  });
}

