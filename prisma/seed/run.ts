/**
 * Idempotent seed: safe to run repeatedly. Creates configuration data only — no fake business data.
 * Existing rows are not overwritten (admins may have edited them), except that the Super Admin
 * role is always re-synchronised to hold every permission.
 */
import type { PrismaClient } from "../../src/generated/prisma/client";
import argon2 from "argon2";
import { DEFAULT_ROLES, ROLE_CODES, SUPER_ADMIN, allPermissionKeys, MODULES, type Module, type Action } from "../../src/lib/permissions";
import { DOC_TYPES, fyCode, type DocType } from "../../src/lib/settings-registry";
import { COA, EXPENSE_CATEGORIES, INCOME_CATEGORIES, UNITS } from "./coa";

export interface SeedOptions {
  adminUsername: string;
  adminPassword: string;
  adminFullName: string;
  adminEmail?: string;
  companyName: string;
  fyStartISO: string; // YYYY-MM-DD
  log?: (msg: string) => void;
}

const ACTION_LABEL: Record<Action, string> = {
  VIEW: "View", CREATE: "Create", EDIT: "Edit", POST: "Post", APPROVE: "Approve", DELETE: "Delete", EXPORT: "Export", PRINT: "Print",
};

export async function runSeed(prisma: PrismaClient, o: SeedOptions) {
  const log = o.log ?? (() => {});

  // 1. Permissions
  for (const key of allPermissionKeys()) {
    const [module, action] = key.split(":") as [Module, Action];
    await prisma.permission.upsert({
      where: { module_action: { module, action } },
      create: { module, action, label: `${ACTION_LABEL[action]} ${MODULES[module].label}` },
      update: { label: `${ACTION_LABEL[action]} ${MODULES[module].label}` },
    });
  }
  const perms = await prisma.permission.findMany();
  const permId = new Map(perms.map((p) => [`${p.module}:${p.action}`, p.id]));
  log(`permissions: ${perms.length}`);

  // 2. Roles
  for (const code of ROLE_CODES) {
    const def = DEFAULT_ROLES[code];
    const existing = await prisma.role.findUnique({ where: { code } });
    if (!existing) {
      await prisma.role.create({
        data: {
          code, name: def.name, description: def.description, isSystem: true,
          permissions: { create: def.permissions.map((k) => ({ permissionId: permId.get(k)! })) },
        },
      });
    } else if (code === SUPER_ADMIN) {
      await prisma.rolePermission.createMany({
        data: perms.map((p) => ({ roleId: existing.id, permissionId: p.id })),
        skipDuplicates: true,
      });
    }
  }
  log(`roles: ${ROLE_CODES.length}`);

  // 3. Company
  if ((await prisma.company.count()) === 0) {
    await prisma.company.create({ data: { name: o.companyName } });
  }

  // 4. Financial year + sequences
  let fy = await prisma.financialYear.findFirst({ where: { isCurrent: true } });
  if (!fy) {
    const start = new Date(`${o.fyStartISO}T00:00:00.000Z`);
    const end = new Date(start);
    end.setUTCFullYear(end.getUTCFullYear() + 1);
    end.setUTCDate(end.getUTCDate() - 1);
    const s = start.toISOString().slice(0, 10);
    const e = end.toISOString().slice(0, 10);
    fy = await prisma.financialYear.create({ data: { name: `FY ${s.slice(0, 4)}-${e.slice(2, 4)}`, startDate: start, endDate: end, isCurrent: true } });
    log(`financial year: ${fy.name}`);
  }
  const code = fyCode(fy.startDate.toISOString().slice(0, 10), fy.endDate.toISOString().slice(0, 10));
  for (const docType of Object.keys(DOC_TYPES) as DocType[]) {
    await prisma.documentSequence.upsert({
      where: { docType_financialYearId: { docType, financialYearId: fy.id } },
      create: { docType, financialYearId: fy.id, prefix: `${DOC_TYPES[docType].prefix}-${code}-` },
      update: {},
    });
  }

  // 5. Chart of accounts (parents first — list is ordered)
  for (const a of COA) {
    const parent = a.parent ? await prisma.chartOfAccount.findUnique({ where: { code: a.parent } }) : null;
    const normal = a.type === "ASSET" || a.type === "EXPENSE" ? "DEBIT" : "CREDIT";
    // Contra-income accounts are debit-normal.
    const normalBalance = a.key === "SALES_RETURNS" || a.key === "SALES_DISCOUNT" || a.key === "DRAWINGS" ? "DEBIT" : normal;
    await prisma.chartOfAccount.upsert({
      where: { code: a.code },
      create: {
        code: a.code, name: a.name, type: a.type, normalBalance, parentId: parent?.id ?? null,
        isGroup: !!a.group, isSystem: !!a.key || !!a.group, systemKey: a.key ?? null, isActive: !a.inactive,
      },
      update: {},
    });
  }
  log(`chart of accounts: ${COA.length}`);

  // 6. Cash money account
  const cash = await prisma.chartOfAccount.findUniqueOrThrow({ where: { systemKey: "CASH" } });
  await prisma.moneyAccount.upsert({ where: { coaId: cash.id }, create: { name: "Cash in Hand", kind: "CASH", coaId: cash.id }, update: {} });

  // 7. Expense / income categories
  for (const [name, coaCode] of EXPENSE_CATEGORIES) {
    const coa = await prisma.chartOfAccount.findUniqueOrThrow({ where: { code: coaCode } });
    await prisma.expenseCategory.upsert({ where: { name }, create: { name, coaId: coa.id }, update: {} });
  }
  for (const [name, coaCode] of INCOME_CATEGORIES) {
    const coa = await prisma.chartOfAccount.findUniqueOrThrow({ where: { code: coaCode } });
    await prisma.incomeCategory.upsert({ where: { name }, create: { name, coaId: coa.id }, update: {} });
  }

  // 8. Units
  for (const [name, shortName, allowDecimal] of UNITS) {
    await prisma.unit.upsert({ where: { name }, create: { name, shortName, allowDecimal }, update: {} });
  }

  // 9. Main warehouse
  if (!(await prisma.warehouse.findFirst({ where: { isDefault: true } }))) {
    await prisma.warehouse.create({ data: { code: "MAIN", name: "Main Warehouse", isDefault: true } });
  }

  // 10. Walk-in customer (retail cash sales only; no credit)
  if (!(await prisma.customer.findFirst({ where: { isWalkIn: true } }))) {
    await prisma.customer.create({
      data: { code: "WALKIN", name: "Walk-in Customer", mobile: "N/A", type: "RETAIL", defaultTier: "RETAIL", creditLimit: "0", isWalkIn: true },
    });
  }

  // 11. Super Admin user
  const superRole = await prisma.role.findUniqueOrThrow({ where: { code: SUPER_ADMIN } });
  if ((await prisma.user.count({ where: { roleId: superRole.id } })) === 0) {
    if (o.adminPassword.length < 10 || !/[A-Za-z]/.test(o.adminPassword) || !/\d/.test(o.adminPassword)) {
      throw new Error("SEED_ADMIN_PASSWORD must be at least 10 characters and contain a letter and a number");
    }
    await prisma.user.create({
      data: {
        username: o.adminUsername.trim().toLowerCase(),
        fullName: o.adminFullName,
        email: o.adminEmail?.trim().toLowerCase() || null,
        passwordHash: await argon2.hash(o.adminPassword, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 }),
        roleId: superRole.id,
        mustChangePassword: true,
      },
    });
    log(`super admin created: ${o.adminUsername} (must change password at first login)`);
  }
}
