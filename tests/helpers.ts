import { prisma } from "@/server/db";
import { ownerDb } from "./owner-db";
import { runSeed } from "../prisma/seed/run";
import { createSession, validateSession, type AuthContext } from "@/server/auth/session";
import { hashPassword } from "@/server/auth/password";

export const ADMIN_PASSWORD = "TestOnly-Seed-2026";
export const TODAY = "2026-12-15";

/** Wipe all data and re-seed configuration (test databases only). */
export async function freshDb() {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  // Protected tables refuse TRUNCATE (migration 20261219000900); the test wipe switches that trigger off
  // for its own transaction only.
  const guarded = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT c.relname AS tablename FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND t.tgname = 'dms_no_truncate'`;
  await ownerDb.$transaction(async (tx) => {
    for (const g of guarded) await tx.$executeRawUnsafe(`ALTER TABLE "${g.tablename}" DISABLE TRIGGER "dms_no_truncate"`);
    // message_templates is filled by migration 20261222000200 (one row per event and channel) and its guard refuses
    // inserts: the wipe puts the rows back, without their editor (users are wiped), like the migration history.
    const templates = await tx.$queryRaw<{ rows: unknown }[]>`SELECT COALESCE(json_agg(jsonb_set(to_jsonb(t), '{updatedById}', 'null'::jsonb)), '[]'::json) AS rows FROM "message_templates" t`;
    await tx.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
    await tx.$executeRawUnsafe(`ALTER TABLE "message_templates" DISABLE TRIGGER "message_templates_guard"`);
    await tx.$executeRaw`INSERT INTO "message_templates" SELECT * FROM json_populate_recordset(NULL::"message_templates", ${JSON.stringify(templates[0].rows)}::json)`;
    await tx.$executeRawUnsafe(`ALTER TABLE "message_templates" ENABLE TRIGGER "message_templates_guard"`);
    for (const g of guarded) await tx.$executeRawUnsafe(`ALTER TABLE "${g.tablename}" ENABLE TRIGGER "dms_no_truncate"`);
  });
  for (const seq of ["product_code_seq", "supplier_code_seq", "customer_code_seq", "rep_code_seq", "employee_code_seq", "message_batch_no_seq"]) await ownerDb.$executeRawUnsafe(`ALTER SEQUENCE "${seq}" RESTART WITH 1`);
  await runSeed(ownerDb, {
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

let pn = 0;
/** Minimal product fixture (category + unit "Piece" unless kg requested). */
export async function makeProduct(opts: { name?: string; kg?: boolean; minStock?: string } = {}) {
  pn += 1;
  const cat = (await prisma.productCategory.findFirst({ where: { name: "Test Category", parentId: null } }))
    ?? (await prisma.productCategory.create({ data: { name: "Test Category" } }));
  const unit = await prisma.unit.findUniqueOrThrow({ where: { name: opts.kg ? "Kilogram" : "Piece" } });
  return prisma.product.create({
    data: {
      code: `TP${pn}${Date.now().toString(36)}`, name: opts.name ?? `Test Product ${pn}`, categoryId: cat.id, unitId: unit.id,
      purchasePrice: "0", wholesalePrice: "0", retailPrice: "0", minStock: opts.minStock ?? "0",
    },
  });
}

export async function mainWarehouse() {
  return prisma.warehouse.findFirstOrThrow({ where: { isDefault: true } });
}

/**
 * Give a money account an opening balance (Dr money account / Cr Opening Equity), as a business
 * does before its first payment. Tests use it so payments pass the overdraw control.
 */
export async function fundAccount(moneyAccountId: string, amount: string, date = "2026-07-01") {
  const { withTx } = await import("@/server/db");
  const { postJournal } = await import("@/server/posting/journal");
  const acc = await prisma.moneyAccount.findUniqueOrThrow({ where: { id: moneyAccountId } });
  const admin = await prisma.user.findFirstOrThrow({ where: { username: "superadmin" } });
  await withTx((tx) => postJournal(tx, {
    date, source: "OPENING_BALANCE", sourceId: `test-fund-${moneyAccountId}-${Date.now()}`, narration: `Opening balance ${acc.name}`, userId: admin.id,
    lines: [{ account: { id: acc.coaId }, debit: amount }, { account: { key: "OPENING_EQUITY" }, credit: amount }],
  }));
}

/** Receive stock through a posted purchase (so it carries a real WAC and journal). */
export async function receiveStock(productId: string, qty: string, rate: string, date = "2026-12-01") {
  const { createPurchase, postPurchase } = await import("@/server/modules/purchases/service");
  const supplier = (await prisma.supplier.findFirst({ where: { code: "TSUP" } }))
    ?? (await prisma.supplier.create({ data: { code: "TSUP", companyName: "Test Supplier", mobile: "01700000000" } }));
  const { auth } = await superAdmin();
  const p = await createPurchase(auth, { date, supplierId: supplier.id, items: [{ productId, qty, rate }], costs: [] }, meta);
  await postPurchase(auth, p.id, {}, meta);
}

/** Product with selling prices. */
export async function makeSellable(opts: { name?: string; wholesale: string; retail: string; minStock?: string; kg?: boolean }) {
  const p = await makeProduct({ name: opts.name, minStock: opts.minStock, kg: opts.kg });
  return prisma.product.update({ where: { id: p.id }, data: { wholesalePrice: opts.wholesale, retailPrice: opts.retail } });
}

/** A custom (non-system) role holding the given permissions, and a user in it. */
export async function userWithCustomRole(code: string, perms: [string, string][]) {
  const role = await prisma.role.create({ data: { code, name: code } });
  for (const [module, action] of perms) {
    const p = await prisma.permission.findFirstOrThrow({ where: { module, action: action as never } });
    await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: p.id } });
  }
  return userWithRole(code);
}
