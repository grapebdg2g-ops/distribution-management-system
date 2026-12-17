import "server-only";
import { prisma, withTx, type Tx } from "../../db";
import { AppError, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import { moneyAccountCreateSchema, moneyAccountUpdateSchema } from "@/lib/validation/accounting";
import { dec, moneyStr } from "@/lib/money";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * Cash, bank and mobile-banking accounts (Phase 4, M2; owner decision D4).
 * Each money account has its own ledger leaf, created with it in one transaction:
 *   CASH   → a sibling of 1110 Cash in Hand under 1100 Current Assets (1115, 1116, …); 1110 never changes
 *   BANK   → under the 1120 Bank Accounts group
 *   MOBILE_BANKING → under the 1130 Mobile Banking group
 * Balances are derived from journal lines. Transfers between accounts are Contra vouchers.
 */

const PLACEMENT = {
  CASH: { parentCode: "1100", candidates: [...range(1115, 1119), ...range(1111, 1114), ...range(11110, 11199)] },
  BANK: { parentCode: "1120", candidates: [...range(1121, 1129), ...range(11210, 11299)] },
  MOBILE_BANKING: { parentCode: "1130", candidates: [...range(1131, 1139), ...range(11310, 11399)] },
} as const;

function range(a: number, b: number) { return Array.from({ length: b - a + 1 }, (_, i) => String(a + i)); }

function fieldError(field: string, message: string) {
  return new AppError("VALIDATION_ERROR", message, { fieldErrors: { [field]: [message] } });
}

async function nextLedgerCode(tx: Tx, kind: keyof typeof PLACEMENT) {
  const used = new Set((await tx.chartOfAccount.findMany({ where: { code: { in: [...PLACEMENT[kind].candidates] } }, select: { code: true } })).map((c) => c.code));
  const code = PLACEMENT[kind].candidates.find((c) => !used.has(c));
  if (!code) throw rule("No free ledger code is left for this kind of account");
  return code;
}

export async function listMoneyAccounts() {
  const [accounts, sums] = await Promise.all([
    prisma.moneyAccount.findMany({ include: { coa: { select: { code: true, name: true, systemKey: true } } }, orderBy: [{ kind: "asc" }, { name: "asc" }] }),
    prisma.$queryRaw<{ accountId: string; net: string }[]>`SELECT "accountId", SUM("debit" - "credit")::text AS net FROM "journal_entry_lines" GROUP BY "accountId"`,
  ]);
  const net = new Map(sums.map((s) => [s.accountId, s.net]));
  return accounts.map((a) => ({
    id: a.id, name: a.name, kind: a.kind, bankName: a.bankName, branch: a.branch, accountNumber: a.accountNumber,
    maskedNumber: mask(a.accountNumber), isActive: a.isActive, coaId: a.coaId, coaCode: a.coa.code, isMainCash: a.coa.systemKey === "CASH",
    balance: moneyStr(dec(net.get(a.coaId) ?? 0)),
  }));
}

/** Account numbers are shown masked in lists: only the last four characters. */
export function mask(n: string | null) {
  if (!n) return "";
  const t = n.replace(/\s+/g, "");
  return t.length <= 4 ? t : `••••${t.slice(-4)}`;
}

export async function createMoneyAccount(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(moneyAccountCreateSchema, raw);
  if (v.kind === "BANK" && !v.bankName) throw fieldError("bankName", "Bank name is required for a bank account");
  return withTx(async (tx) => {
    if (await tx.moneyAccount.findUnique({ where: { name: v.name } })) throw fieldError("name", "An account with this name already exists");
    const parent = await tx.chartOfAccount.findUniqueOrThrow({ where: { code: PLACEMENT[v.kind].parentCode } });
    const code = await nextLedgerCode(tx, v.kind);
    const coa = await tx.chartOfAccount.create({ data: { code, name: v.name, type: "ASSET", normalBalance: "DEBIT", parentId: parent.id } });
    const acc = await tx.moneyAccount.create({ data: { name: v.name, kind: v.kind, coaId: coa.id, bankName: v.bankName, branch: v.branch, accountNumber: v.accountNumber } });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "MoneyAccount", entityId: acc.id, after: { name: v.name, kind: v.kind, ledgerCode: code, bankName: v.bankName, branch: v.branch, accountNumber: mask(v.accountNumber) }, ...meta });
    return { ...acc, ledgerCode: code };
  });
}

/** Edit name and bank details; the kind and the ledger account never change. The ledger leaf is renamed with it. */
export async function updateMoneyAccount(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(moneyAccountUpdateSchema, raw);
  return withTx(async (tx) => {
    const before = await tx.moneyAccount.findUnique({ where: { id }, include: { coa: true } });
    if (!before) throw notFound("Money account");
    if (before.kind === "BANK" && !v.bankName) throw fieldError("bankName", "Bank name is required for a bank account");
    const dup = await tx.moneyAccount.findUnique({ where: { name: v.name } });
    if (dup && dup.id !== id) throw fieldError("name", "An account with this name already exists");
    const after = await tx.moneyAccount.update({ where: { id }, data: { name: v.name, bankName: v.bankName, branch: v.branch, accountNumber: v.accountNumber } });
    if (before.coa.name !== v.name) await tx.chartOfAccount.update({ where: { id: before.coaId }, data: { name: v.name } });
    await audit(tx, {
      userId: actor.user.id, action: "UPDATE", entity: "MoneyAccount", entityId: id,
      before: { name: before.name, bankName: before.bankName, branch: before.branch, accountNumber: mask(before.accountNumber) },
      after: { name: after.name, bankName: after.bankName, branch: after.branch, accountNumber: mask(after.accountNumber) }, ...meta,
    });
    return after;
  });
}

/** Deactivate only at a zero balance (the database checks too); the main Cash in Hand account stays active. */
export async function setMoneyAccountActive(actor: AuthContext, id: string, active: boolean, meta: Meta) {
  return withTx(async (tx) => {
    const a = await tx.moneyAccount.findUnique({ where: { id }, include: { coa: true } });
    if (!a) throw notFound("Money account");
    if (a.isActive === active) return a;
    if (!active) {
      if (a.coa.systemKey === "CASH") throw rule("The main Cash in Hand account cannot be deactivated");
      const r = await tx.$queryRaw<{ net: string }[]>`SELECT COALESCE(SUM("debit" - "credit"), 0)::text AS net FROM "journal_entry_lines" WHERE "accountId" = ${a.coaId}`;
      const bal = dec(r[0].net);
      if (!bal.isZero()) throw rule(`The balance is ${moneyStr(bal)}: move the money out with a Contra voucher before deactivating`);
    }
    const after = await tx.moneyAccount.update({ where: { id }, data: { isActive: active } });
    if (!a.coa.isSystem) await tx.chartOfAccount.update({ where: { id: a.coaId }, data: { isActive: active } });
    await audit(tx, { userId: actor.user.id, action: active ? "ACTIVATE" : "DEACTIVATE", entity: "MoneyAccount", entityId: id, before: { isActive: a.isActive }, after: { isActive: active }, ...meta });
    return after;
  });
}
