/**
 * Phase 5 Step 1 (docs/PHASE5_PLAN.md §5, §8, §10): approval rights for the new approval types (canDecide and its
 * SQL mirror dms_may_decide), the SR/DSR Receivable and Commission Payable posting rules, the new system account
 * and the additive permission seed.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { ownerDb } from "../owner-db";
import { canDecide } from "@/server/modules/approvals/service";
import { createRep } from "@/server/modules/sr/service";
import { postJournal } from "@/server/posting/journal";
import { ROLE_CODES, DEFAULT_ROLES } from "@/lib/permissions";
import { runSeed } from "../../prisma/seed/run";
import { COA } from "../../prisma/seed/coa";
import { freshDb, meta, superAdmin, userWithCustomRole, userWithRole, ADMIN_PASSWORD } from "../helpers";
import type { ApprovalType } from "@/generated/prisma/enums";

type Who = Awaited<ReturnType<typeof userWithRole>>;
const ALL_TYPES: ApprovalType[] = [
  "BACKDATED_STOCK", "STOCK_ADJUSTMENT", "CREDIT_LIMIT_OVERRIDE", "NEGATIVE_STOCK", "REVERSAL", "JOURNAL_VOUCHER", "PRICE_BELOW_COST",
  "OPENING_BALANCE_IMPORT", "PERIOD_UNLOCK", "YEAR_END_CLOSE",
  "COMMISSION_STATEMENT", "SR_SHORTAGE_WRITE_OFF", "COMMISSION_OFFSET", "SR_DEPOSIT_REVERSAL", "FIELD_COLLECTION_REVERSAL", "SALARY_SHEET",
];
const SR_ACC: ApprovalType[] = ["COMMISSION_STATEMENT", "SR_SHORTAGE_WRITE_OFF", "COMMISSION_OFFSET", "SR_DEPOSIT_REVERSAL", "FIELD_COLLECTION_REVERSAL"];

let admin: Who;
const users: Record<string, Who> = {};
let repId = "";
const seedOpts = { adminUsername: "superadmin", adminPassword: ADMIN_PASSWORD, adminFullName: "Super Administrator", companyName: "Test Distribution Ltd", fyStartISO: "2026-07-01" };

const mayDecide = async (userId: string, type: ApprovalType) =>
  (await prisma.$queryRaw<{ ok: boolean }[]>`SELECT dms_may_decide(${userId}, ${type}, 'Doc', 'doc-1') AS ok`)[0].ok;
const grantsOf = async (code: string) =>
  (await prisma.rolePermission.findMany({ where: { role: { code } }, include: { permission: true } })).map((rp) => `${rp.permission.module}:${rp.permission.action}`).sort();

beforeAll(async () => {
  await freshDb();
  admin = await superAdmin();
  users.SUPER_ADMIN = admin;
  for (const code of ROLE_CODES.filter((c) => c !== "SUPER_ADMIN")) users[code] = await userWithRole(code);
  users.SR_APPROVE_ONLY = await userWithCustomRole("P5_SR_ONLY", [["approvals", "APPROVE"], ["sr", "APPROVE"]]);
  users.ACC_APPROVE_ONLY = await userWithCustomRole("P5_ACC_ONLY", [["approvals", "APPROVE"], ["accounting", "APPROVE"]]);
  users.BOTH = await userWithCustomRole("P5_BOTH", [["approvals", "APPROVE"], ["sr", "APPROVE"], ["accounting", "APPROVE"]]);
  users.SALARY_ONLY = await userWithCustomRole("P5_SALARY", [["approvals", "APPROVE"], ["salary", "APPROVE"]]);
  repId = (await createRep(admin.auth, { name: "Test Rep", type: "SR", mobile: "01700000001", status: "ACTIVE" }, meta)).id;
});

describe("approval rights: canDecide ↔ dms_may_decide (B2, B3, C3, D2, E1, F1)", () => {
  it("agree for every approval type and every role", async () => {
    for (const [who, u] of Object.entries(users)) {
      for (const type of ALL_TYPES) {
        expect(await mayDecide(u.user.id, type), `${who} ${type}`).toBe(canDecide(u.auth, type));
      }
    }
  });

  it("Phase 5 SR/accounting approvals need BOTH sr:APPROVE and accounting:APPROVE", () => {
    for (const type of SR_ACC) {
      expect(canDecide(users.SR_APPROVE_ONLY.auth, type), type).toBe(false);
      expect(canDecide(users.ACC_APPROVE_ONLY.auth, type), type).toBe(false);
      expect(canDecide(users.BOTH.auth, type), type).toBe(true);
      expect(canDecide(users.ADMIN.auth, type), type).toBe(true);
      expect(canDecide(users.ACCOUNTANT.auth, type), type).toBe(true);
      for (const r of ["MANAGER", "SALES_MANAGER", "SALES_REPRESENTATIVE", "DATA_ENTRY_OPERATOR"]) expect(canDecide(users[r].auth, type), `${r} ${type}`).toBe(false);
    }
  });

  it("salary sheets are decided only with salary:APPROVE (Admin, Accountant, Super Admin)", () => {
    const yes = Object.entries(users).filter(([, u]) => canDecide(u.auth, "SALARY_SHEET")).map(([k]) => k).sort();
    expect(yes).toEqual(["ACCOUNTANT", "ADMIN", "SALARY_ONLY", "SUPER_ADMIN"]);
  });

  it("the database refuses a Phase 5 decision by a user without both permissions, and self-approval (direct SQL)", async () => {
    const r = await withTx((tx) => tx.approvalRequest.create({ data: { type: "COMMISSION_STATEMENT", entity: "CommissionStatement", entityId: "cs-1", reason: "March", requestedById: users.ACCOUNTANT.user.id } }));
    const decideAs = (userId: string) => withTx((tx) => tx.approvalRequest.update({ where: { id: r.id }, data: { status: "APPROVED", decidedById: userId } }));
    await expect(decideAs(users.SR_APPROVE_ONLY.user.id)).rejects.toThrow(/not an active user allowed to decide COMMISSION_STATEMENT/);
    await expect(decideAs(users.ACC_APPROVE_ONLY.user.id)).rejects.toThrow(/not an active user allowed to decide/);
    await expect(decideAs(users.ACCOUNTANT.user.id)).rejects.toThrow(/approval_not_self/);
    await decideAs(users.BOTH.user.id);
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("APPROVED");
  });
});

describe("SR/DSR Receivable (1250) and Commission Payable (2300)", () => {
  const line = (key: "SR_RECEIVABLE" | "COMMISSION_PAYABLE" | "AR" | "COMMISSION_EXPENSE", side: "debit" | "credit", extra: Record<string, unknown> = {}) =>
    ({ account: { key }, [side]: "100.00", ...extra });

  it("the engine refuses a line without the rep and a document that may not post there", async () => {
    const customer = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
    await expect(withTx((tx) => postJournal(tx, { date: "2026-12-15", source: "SR_COLLECTION", narration: "t", userId: admin.user.id,
      lines: [line("SR_RECEIVABLE", "debit"), line("AR", "credit", { customerId: customer.id })] }))).rejects.toThrow(/requires a salesRep/);
    await expect(withTx((tx) => postJournal(tx, { date: "2026-12-15", source: "SALE", narration: "t", userId: admin.user.id,
      lines: [line("SR_RECEIVABLE", "debit", { salesRepId: repId }), line("AR", "credit", { customerId: customer.id })] }))).rejects.toThrow(/posted only by the SR\/DSR/);
    await expect(withTx((tx) => postJournal(tx, { date: "2026-12-15", source: "SR_DEPOSIT", narration: "t", userId: admin.user.id,
      lines: [line("COMMISSION_EXPENSE", "debit"), line("COMMISSION_PAYABLE", "credit", { salesRepId: repId })] }))).rejects.toThrow(/posted only by the SR\/DSR/);
  });

  it("accepts a commission posting with the rep, and its reversal", async () => {
    const e = await withTx((tx) => postJournal(tx, { date: "2026-12-15", source: "COMMISSION", narration: "t", userId: admin.user.id,
      lines: [line("COMMISSION_EXPENSE", "debit"), line("COMMISSION_PAYABLE", "credit", { salesRepId: repId })] }));
    const { reverseJournal } = await import("@/server/posting/journal");
    await withTx((tx) => reverseJournal(tx, e.id, { date: "2026-12-15", reason: "test", userId: admin.user.id }));
    const bal = await prisma.journalLine.aggregate({ where: { salesRepId: repId }, _sum: { debit: true, credit: true } });
    expect(bal._sum.debit?.toString()).toBe(bal._sum.credit?.toString());
  });

  it("the database refuses, at commit, a line on 1250 / 2300 without the rep or from another document (direct SQL)", async () => {
    const acc = Object.fromEntries((await prisma.chartOfAccount.findMany({ where: { systemKey: { in: ["SR_RECEIVABLE", "COMMISSION_PAYABLE", "CASH", "COMMISSION_EXPENSE"] } } })).map((a) => [a.systemKey!, a.id]));
    const fy = await prisma.financialYear.findFirstOrThrow({ where: { isCurrent: true } });
    let k = 0;
    const attempt = (source: string, account: string, rep: string | null) => withTx(async (tx) => {
      k += 1;
      const id = `p5-je-${k}-${Date.now()}`;
      await tx.$executeRawUnsafe(`INSERT INTO "journal_entries" ("id","entryNo","date","financialYearId","source","narration","totalDebit","totalCredit","createdById")
        VALUES ('${id}','P5-T-${k}-${Date.now()}','2026-12-15','${fy.id}','${source}','t',100,100,'${admin.user.id}')`);
      await tx.$executeRawUnsafe(`INSERT INTO "journal_entry_lines" ("id","journalEntryId","lineNo","accountId","debit","credit","salesRepId","date")
        VALUES ('${id}-1','${id}',1,'${acc[account]}',100,0,${rep ? `'${rep}'` : "NULL"},'2026-12-15'),
               ('${id}-2','${id}',2,'${acc.CASH}',0,100,NULL,'2026-12-15')`);
    });
    await expect(attempt("SR_DEPOSIT", "SR_RECEIVABLE", null)).rejects.toThrow(/must name the SR\/DSR/);
    await expect(attempt("SALE", "SR_RECEIVABLE", repId)).rejects.toThrow(/DMS_ACCOUNT_RESTRICTED: .* posted only by the SR\/DSR/);
    await expect(attempt("COMMISSION", "SR_RECEIVABLE", repId)).rejects.toThrow(/DMS_ACCOUNT_RESTRICTED/);
    await expect(attempt("SR_DEPOSIT", "COMMISSION_PAYABLE", repId)).rejects.toThrow(/DMS_ACCOUNT_RESTRICTED/);
    await expect(attempt("OPENING_BALANCE", "COMMISSION_PAYABLE", repId)).rejects.toThrow(/DMS_ACCOUNT_RESTRICTED/);
  });
});

describe("Settings → Roles with the Phase 5 keys", () => {
  it("saves a role holding salary and field-collection keys; an unknown key is still refused", async () => {
    const { getRole, updateRole } = await import("@/server/modules/roles/service");
    const role = await prisma.role.findUniqueOrThrow({ where: { code: "SALES_REPRESENTATIVE" } });
    const current = (await getRole(role.id)).permissions;
    expect(current).toContain("field_collections:CREATE");
    await updateRole(admin.auth, role.id, { name: role.name, permissions: [...current, "reports:VIEW"] }, meta);
    expect(await grantsOf("SALES_REPRESENTATIVE")).toEqual([...current, "reports:VIEW"].sort());
    await expect(updateRole(admin.auth, role.id, { name: role.name, permissions: [...current, "field_collections:APPROVE"] }, meta)).rejects.toThrow(/Unknown permission/);
    await expect(updateRole(admin.auth, role.id, { name: role.name, permissions: [...current, "Bad_Key:VIEW"] }, meta)).rejects.toThrow();
    await updateRole(admin.auth, role.id, { name: role.name, permissions: current }, meta);
  });
});

describe("seed (docs/PHASE5_PLAN.md §5)", () => {
  it("creates the SR/DSR Cash Shortage Write-off expense account under 6000 (B7)", async () => {
    const a = await prisma.chartOfAccount.findUniqueOrThrow({ where: { systemKey: "SR_SHORTAGE_WRITE_OFF" }, include: { parent: true } });
    expect([a.code, a.name, a.type, a.parent?.code, a.isGroup, a.isActive]).toEqual(["6860", "SR/DSR Cash Shortage Write-off", "EXPENSE", "6000", false, true]);
  });

  it("an upgraded database gets the new keys only on the approved roles; no other grant changes; twice changes nothing", async () => {
    // Simulate a Phase 4 database: remove the Phase 5 permission keys, then add a custom role and a custom edit.
    await ownerDb.permission.deleteMany({ where: { module: { in: ["salary", "field_collections"] } } });
    const before: Record<string, string[]> = {};
    for (const code of ROLE_CODES) before[code] = await grantsOf(code);
    await runSeed(prisma, seedOpts);
    for (const code of ROLE_CODES) {
      const now = await grantsOf(code);
      const added = now.filter((k) => !before[code].includes(k));
      const removed = before[code].filter((k) => !now.includes(k));
      expect(removed, code).toEqual([]);
      const expected = DEFAULT_ROLES[code].permissions.filter((k) => k.startsWith("salary:") || k.startsWith("field_collections:")).sort();
      expect(added.sort(), code).toEqual(expected);
    }
    expect(await grantsOf("P5_BOTH")).toEqual(["accounting:APPROVE", "approvals:APPROVE", "sr:APPROVE"]);
    const once: Record<string, string[]> = {};
    for (const code of ROLE_CODES) once[code] = await grantsOf(code);
    await runSeed(prisma, seedOpts);
    for (const code of ROLE_CODES) expect(await grantsOf(code), code).toEqual(once[code]);
  });

  it("respects a later edit: a removed Phase 5 grant is not put back by the next seed", async () => {
    const role = await prisma.role.findUniqueOrThrow({ where: { code: "ACCOUNTANT" } });
    const p = await prisma.permission.findFirstOrThrow({ where: { module: "salary", action: "EXPORT" } });
    await prisma.rolePermission.delete({ where: { roleId_permissionId: { roleId: role.id, permissionId: p.id } } });
    await runSeed(prisma, seedOpts);
    expect(await grantsOf("ACCOUNTANT")).not.toContain("salary:EXPORT");
  });

  it("stops with a clear message when a new system account's code is already taken", async () => {
    // A later phase adds a system account whose code an older database already uses for a Settings-created
    // account (6700 Office Expenses stands in for it): the seed must stop instead of silently using that account.
    COA.push({ code: "6700", name: "Some New System Account", type: "EXPENSE", parent: "6000", key: "P5_TEST_KEY" });
    try {
      await expect(runSeed(prisma, seedOpts)).rejects.toThrow(/Account code 6700 is already used by another account/);
    } finally {
      COA.pop();
    }
    expect((await prisma.chartOfAccount.findUniqueOrThrow({ where: { code: "6700" } })).systemKey).toBeNull();
  });
});

