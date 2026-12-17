import "server-only";
import { prisma, withTx, type Db } from "../../db";
import { AppError, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import { accountCreateSchema, accountUpdateSchema } from "@/lib/validation/accounting";
import { JOURNAL_VOUCHER_ONLY, NEVER_IN_ACCOUNTING_DOCS, type SystemAccountKey } from "../../posting/accounts";
import { D, dec, moneyStr } from "@/lib/money";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * Chart of Accounts management (Phase 4, M1; owner decisions D3, C5).
 * Balances are always derived from journal lines; nothing here stores or edits a balance.
 * The database (migration 20261219000200) enforces the same protection as this service.
 */

export type AccountRow = {
  id: string; code: string; name: string; type: string; normalBalance: string; parentId: string | null;
  isGroup: boolean; isSystem: boolean; systemKey: string | null; isActive: boolean; depth: number;
  /** Balance in the account's normal direction (Dr − Cr for debit-normal), groups include their accounts. */
  balance: string; posted: boolean; hasChildren: boolean; moneyAccount: boolean;
};

/** Every account in code order with derived balances (as of a date when given). */
export async function accountTree(db: Db = prisma, asOfISO?: string): Promise<AccountRow[]> {
  const [accounts, sums, money] = await Promise.all([
    db.chartOfAccount.findMany({ orderBy: { code: "asc" } }),
    asOfISO
      ? db.$queryRaw<{ accountId: string; net: string; n: number }[]>`SELECT "accountId", SUM("debit" - "credit")::text AS net, COUNT(*)::int AS n FROM "journal_entry_lines" WHERE "date" <= ${asOfISO}::date GROUP BY "accountId"`
      : db.$queryRaw<{ accountId: string; net: string; n: number }[]>`SELECT "accountId", SUM("debit" - "credit")::text AS net, COUNT(*)::int AS n FROM "journal_entry_lines" GROUP BY "accountId"`,
    db.moneyAccount.findMany({ select: { coaId: true } }),
  ]);
  const posted = asOfISO
    ? new Set((await db.$queryRaw<{ accountId: string }[]>`SELECT DISTINCT "accountId" FROM "journal_entry_lines"`).map((r) => r.accountId))
    : new Set(sums.map((s) => s.accountId));
  const net = new Map(sums.map((s) => [s.accountId, dec(s.net)]));
  const byParent = new Map<string | null, typeof accounts>();
  for (const a of accounts) byParent.set(a.parentId, [...(byParent.get(a.parentId) ?? []), a]);
  const moneySet = new Set(money.map((m) => m.coaId));

  // Roll the Dr − Cr net up to every group.
  const total = new Map<string, InstanceType<typeof D>>();
  const sumOf = (id: string): InstanceType<typeof D> => {
    const cached = total.get(id);
    if (cached) return cached;
    let t = net.get(id) ?? new D(0);
    for (const c of byParent.get(id) ?? []) t = t.plus(sumOf(c.id));
    total.set(id, t);
    return t;
  };

  const out: AccountRow[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const a of byParent.get(parentId) ?? []) {
      const n = sumOf(a.id);
      out.push({
        id: a.id, code: a.code, name: a.name, type: a.type, normalBalance: a.normalBalance, parentId: a.parentId,
        isGroup: a.isGroup, isSystem: a.isSystem, systemKey: a.systemKey, isActive: a.isActive, depth,
        balance: moneyStr(a.normalBalance === "DEBIT" ? n : n.neg()), posted: posted.has(a.id),
        hasChildren: (byParent.get(a.id) ?? []).length > 0, moneyAccount: moneySet.has(a.id),
      });
      walk(a.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export type AccountPurpose = "jv" | "counter" | "expense-category" | "income-category" | "parent";

/**
 * Accounts a picker may offer. Restricted accounts are filtered on the server (D9, D10, C3); the posting
 * services and the database refuse them as well.
 *   jv               any active posting account except the never-allowed ones
 *   counter          the other side of a receipt / payment voucher: also no money accounts, AR / AP,
 *                    Opening Balance Equity or sales accounts
 *   expense-category active expense accounts an expense may use
 *   income-category  active income accounts other income may use
 *   parent           group accounts (to create an account under)
 */
export async function accountOptions(purpose: AccountPurpose, keep: string[] = []) {
  const rows = await prisma.chartOfAccount.findMany({ orderBy: { code: "asc" }, include: { moneyAccount: { select: { id: true } } } });
  const never = new Set<string>(NEVER_IN_ACCOUNTING_DOCS);
  const jvOnly = new Set<string>(JOURNAL_VOUCHER_ONLY);
  const ok = (a: (typeof rows)[number]) => {
    if (purpose === "parent") return a.isGroup && a.isActive;
    if (a.isGroup || !a.isActive) return false;
    if (a.systemKey && never.has(a.systemKey)) return false;
    if (purpose === "jv") return true;
    if (purpose === "counter") return !a.moneyAccount && !(a.systemKey && jvOnly.has(a.systemKey));
    if (purpose === "expense-category") return a.type === "EXPENSE" && !a.moneyAccount;
    return a.type === "INCOME" && !(a.systemKey && jvOnly.has(a.systemKey));
  };
  return rows
    .filter((a) => ok(a) || keep.includes(a.id))
    .map((a) => ({ id: a.id, code: a.code, name: a.name, type: a.type, systemKey: a.systemKey as SystemAccountKey | null, isMoney: !!a.moneyAccount, partyRequired: (a.systemKey === "AR" ? "customer" : a.systemKey === "AP" ? "supplier" : null) as "customer" | "supplier" | null }));
}

async function hasPostings(db: Db, id: string) {
  return !!(await db.journalLine.findFirst({ where: { accountId: id }, select: { id: true } }));
}

async function netBalance(db: Db, id: string) {
  const r = await db.$queryRaw<{ net: string }[]>`SELECT COALESCE(SUM("debit" - "credit"), 0)::text AS net FROM "journal_entry_lines" WHERE "accountId" = ${id}`;
  return dec(r[0].net);
}

function fieldError(field: string, message: string) {
  return new AppError("VALIDATION_ERROR", message, { fieldErrors: { [field]: [message] } });
}

const snapshot = (a: { code: string; name: string; type: string; parentId: string | null; isGroup: boolean; isActive: boolean }) =>
  ({ code: a.code, name: a.name, type: a.type, parentId: a.parentId, isGroup: a.isGroup, isActive: a.isActive });

export async function createAccount(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(accountCreateSchema, raw);
  return withTx(async (tx) => {
    const parent = await tx.chartOfAccount.findUnique({ where: { id: v.parentId } });
    if (!parent) throw fieldError("parentId", "Parent group not found");
    if (!parent.isGroup) throw fieldError("parentId", "The parent must be a group account");
    if (!parent.isActive) throw fieldError("parentId", "The parent group is inactive");
    if (await tx.chartOfAccount.findUnique({ where: { code: v.code } })) throw fieldError("code", `Code ${v.code} is already used`);
    const a = await tx.chartOfAccount.create({
      data: { code: v.code, name: v.name, type: parent.type, normalBalance: parent.normalBalance, parentId: parent.id, isGroup: v.isGroup },
    });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "ChartOfAccount", entityId: a.id, after: snapshot(a), ...meta });
    return a;
  });
}

/** Rename any account; change code or parent only for a non-system account with no postings. */
export async function updateAccount(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(accountUpdateSchema, raw);
  return withTx(async (tx) => {
    const before = await tx.chartOfAccount.findUnique({ where: { id } });
    if (!before) throw notFound("Account");
    const codeChange = v.code !== undefined && v.code !== before.code;
    const parentChange = v.parentId !== undefined && v.parentId !== "" && v.parentId !== before.parentId;
    if ((codeChange || parentChange) && before.isSystem) throw rule("Only the name of a system account can be changed");
    if ((codeChange || parentChange) && (await hasPostings(tx, id))) {
      throw rule("This account has postings: its code and parent stay as they are so past records keep their meaning. You can still rename it.");
    }
    let parentData = {};
    if (parentChange) {
      const parent = await tx.chartOfAccount.findUnique({ where: { id: v.parentId! } });
      if (!parent || !parent.isGroup) throw fieldError("parentId", "The parent must be a group account");
      if (parent.type !== before.type) throw fieldError("parentId", "The parent must be a group of the same type");
      if (parent.id === id) throw fieldError("parentId", "An account cannot be its own parent");
      // No cycles: the new parent may not sit under this account.
      for (let p: string | null = parent.parentId; p; p = (await tx.chartOfAccount.findUnique({ where: { id: p }, select: { parentId: true } }))?.parentId ?? null) {
        if (p === id) throw fieldError("parentId", "A group cannot be moved under one of its own accounts");
      }
      parentData = { parentId: parent.id };
    }
    if (codeChange && (await tx.chartOfAccount.findUnique({ where: { code: v.code! } }))) throw fieldError("code", `Code ${v.code} is already used`);
    const after = await tx.chartOfAccount.update({ where: { id }, data: { name: v.name, ...(codeChange ? { code: v.code } : {}), ...parentData } });
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "ChartOfAccount", entityId: id, before: snapshot(before), after: snapshot(after), ...meta });
    return after;
  });
}

/** Deactivate (zero balance only; a group only when its accounts are inactive) or reactivate (D3). */
export async function setAccountActive(actor: AuthContext, id: string, active: boolean, meta: Meta) {
  return withTx(async (tx) => {
    const a = await tx.chartOfAccount.findUnique({ where: { id }, include: { moneyAccount: true } });
    if (!a) throw notFound("Account");
    if (a.isActive === active) return a;
    if (a.isSystem) throw rule("System accounts cannot be deactivated");
    if (!active) {
      if (a.moneyAccount) throw rule("This ledger account belongs to a cash, bank or mobile account: deactivate it under Money Accounts");
      if (a.isGroup && (await tx.chartOfAccount.findFirst({ where: { parentId: id, isActive: true } }))) throw rule("Deactivate the accounts under this group first");
      if (!a.isGroup) {
        const bal = await netBalance(tx, id);
        if (!bal.isZero()) throw rule(`The balance is ${moneyStr(bal.abs())}: an account can be deactivated only when its balance is zero`);
      }
      if (await tx.expenseCategory.findFirst({ where: { coaId: id, isActive: true } }) || await tx.incomeCategory.findFirst({ where: { coaId: id, isActive: true } })) {
        throw rule("An active expense or income category uses this account: change or deactivate the category first");
      }
    } else if (a.parentId) {
      const parent = await tx.chartOfAccount.findUniqueOrThrow({ where: { id: a.parentId } });
      if (!parent.isActive) throw rule("Activate its parent group first");
    }
    const after = await tx.chartOfAccount.update({ where: { id }, data: { isActive: active } });
    await audit(tx, { userId: actor.user.id, action: active ? "ACTIVATE" : "DEACTIVATE", entity: "ChartOfAccount", entityId: id, before: snapshot(a), after: snapshot(after), ...meta });
    return after;
  });
}

/** Only a non-system account that was never posted to and has nothing under it (D3). */
export async function deleteAccount(actor: AuthContext, id: string, meta: Meta) {
  return withTx(async (tx) => {
    const a = await tx.chartOfAccount.findUnique({ where: { id }, include: { moneyAccount: true } });
    if (!a) throw notFound("Account");
    if (a.isSystem) throw rule("System accounts cannot be deleted");
    if (await hasPostings(tx, id)) throw rule("An account with postings cannot be deleted; deactivate it instead");
    if (await tx.chartOfAccount.findFirst({ where: { parentId: id } })) throw rule("Delete or move the accounts under this group first");
    if (a.moneyAccount) throw rule("This ledger account belongs to a cash, bank or mobile account");
    if (await tx.expenseCategory.findFirst({ where: { coaId: id } }) || await tx.incomeCategory.findFirst({ where: { coaId: id } }) || await tx.voucherLine.findFirst({ where: { accountId: id } })) {
      throw rule("A category or a draft voucher uses this account");
    }
    await tx.chartOfAccount.delete({ where: { id } });
    await audit(tx, { userId: actor.user.id, action: "DELETE", entity: "ChartOfAccount", entityId: id, before: snapshot(a), ...meta });
    return { id };
  });
}

/** History of an account's changes (audit log), shown on the account panel. */
export async function accountHistory(id: string) {
  return prisma.auditLog.findMany({ where: { entity: "ChartOfAccount", entityId: id }, orderBy: { createdAt: "desc" }, take: 50, include: { user: { select: { fullName: true } } } });
}
