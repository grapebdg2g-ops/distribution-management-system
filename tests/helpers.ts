import { prisma } from "@/server/db";
import { runSeed } from "../prisma/seed/run";
import { createSession, validateSession, type AuthContext } from "@/server/auth/session";
import { hashPassword } from "@/server/auth/password";

export const ADMIN_PASSWORD = "TestOnly-Seed-2026";
export const TODAY = "2026-12-15";

/** Wipe all data (TRUNCATE bypasses the immutability row triggers) and re-seed configuration. */
export async function freshDb() {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await runSeed(prisma, {
    adminUsername: "superadmin",
    adminPassword: ADMIN_PASSWORD,
    adminFullName: "Super Administrator",
    companyName: "Test Distribution Ltd",
    fyStartISO: "2026-07-01",
  });
}

let n = 0;
/** Create a user with the given role code and return a validated auth context for it. */
export async function userWithRole(roleCode: string, opts: { mustChangePassword?: boolean; password?: string } = {}) {
  const role = await prisma.role.findUniqueOrThrow({ where: { code: roleCode } });
  n += 1;
  const user = await prisma.user.create({
    data: {
      username: `${roleCode.toLowerCase()}_${n}_${Date.now().toString(36)}`,
      fullName: `${role.name} User`,
      roleId: role.id,
      passwordHash: await hashPassword(opts.password ?? "Password123"),
      mustChangePassword: opts.mustChangePassword ?? false,
    },
  });
  const s = await createSession(prisma, user.id, { ip: "127.0.0.1" });
  const auth = (await validateSession(prisma, s.token)) as AuthContext;
  return { user, auth, token: s.token, csrf: s.csrfToken };
}

export async function superAdmin() {
  const u = await prisma.user.findUniqueOrThrow({ where: { username: "superadmin" } });
  await prisma.user.update({ where: { id: u.id }, data: { mustChangePassword: false } });
  const s = await createSession(prisma, u.id, { ip: "127.0.0.1" });
  return { user: u, auth: (await validateSession(prisma, s.token)) as AuthContext, token: s.token, csrf: s.csrfToken };
}

export const meta = { ip: "127.0.0.1", requestId: "test" };
