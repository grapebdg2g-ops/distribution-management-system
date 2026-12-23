import "server-only";
import { prisma, withTx, Prisma, type Tx } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { removeAllAttachments, removeFiles, type RemovedFile } from "../attachments/service";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import { can, type AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { postJournal } from "../../posting/journal";
import { nextDocNumber } from "../../posting/numbering";
import { assertFundsAvailable } from "../../posting/funds";
import { JOURNAL_VOUCHER_ONLY, NEVER_IN_ACCOUNTING_DOCS } from "../../posting/accounts";
import { assertNotFuture } from "../purchases/service";
import { decideApprovalIn, requestApprovalIn } from "../approvals/service";
import { approvalThreshold, reversalInfo } from "./reversals";
import { accountOptions } from "./coa";
import { postSchema, voucherSchema, type VoucherInput } from "@/lib/validation/accounting";
import { D, dec, formatBDT, money, moneyStr, type Dec } from "@/lib/money";
import { dbDateToISO, isoToDbDate } from "@/lib/dates";
import type { DocType } from "@/lib/settings-registry";
import type { VoucherType } from "@/generated/prisma/enums";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * Receipt, payment, contra and journal vouchers (Phase 4, M3; owner decisions D1, D9, D10, D12, C1–C3).
 *
 *   RV  Dr one cash / bank / mobile account,  Cr other allowed accounts (no AR / AP, D9)
 *   PV  Dr other allowed accounts,            Cr one cash / bank / mobile account (overdraw policy)
 *   CV  money account → money account only (overdraw policy on the source)
 *   JV  any allowed account; the only voucher that may touch AR (with a customer), AP (with a
 *       supplier), Opening Balance Equity 3900 and the sales accounts (D9, D12, C3)
 *
 * Never allowed: Inventory, SR Receivable, Commission Payable (D10), Retained Earnings, COGS, Rounding
 * (C3), group or inactive accounts.
 *
 * Draft → (Pending approval) → Posted → Reversed. A JV above the approval threshold, or touching 3900,
 * needs approval by another user with accounting APPROVE (D1, C1, C2); it posts in the approval
 * transaction, and a rejection returns it to draft. The database checks the same rules (migration
 * 20261219000100).
 */

export const VOUCHER_LABEL: Record<VoucherType, string> = { RECEIPT: "Receipt voucher", PAYMENT: "Payment voucher", CONTRA: "Contra voucher", JOURNAL: "Journal voucher" };
const DOC_TYPE: Record<VoucherType, DocType> = { RECEIPT: "VOUCHER_RECEIPT", PAYMENT: "VOUCHER_PAYMENT", CONTRA: "VOUCHER_CONTRA", JOURNAL: "VOUCHER_JOURNAL" };

const lineError = (i: number, field: string, message: string) =>
  new AppError("VALIDATION_ERROR", `Line ${i + 1}: ${message}`, { fieldErrors: { [`lines.${i}.${field}`]: [message] } });

interface CheckedLine { accountId: string; debit: Dec; credit: Dec; customerId: string | null; supplierId: string | null; memo: string | null; isMoney: boolean; systemKey: string | null; moneyAccountId: string | null }

/** Check the lines against the voucher type's rules. `requireBalanced` at posting (drafts may be unbalanced). */
async function checkLines(db: Tx | typeof prisma, v: Pick<VoucherInput, "type" | "lines">, requireBalanced: boolean) {
  const ids = [...new Set(v.lines.map((l) => l.accountId))];
  const accounts = await db.chartOfAccount.findMany({ where: { id: { in: ids } }, include: { moneyAccount: { select: { id: true, isActive: true } } } });
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const never = new Set<string>(NEVER_IN_ACCOUNTING_DOCS);
  const jvOnly = new Set<string>(JOURNAL_VOUCHER_ONLY);
  const lines: CheckedLine[] = [];
  v.lines.forEach((l, i) => {
    const a = byId.get(l.accountId);
    if (!a) throw lineError(i, "accountId", "Select an account");
    if (a.isGroup) throw lineError(i, "accountId", `${a.name} is a group; select an account under it`);
    if (!a.isActive || (a.moneyAccount && !a.moneyAccount.isActive)) throw lineError(i, "accountId", `${a.name} is inactive`);
    if (a.systemKey && never.has(a.systemKey)) throw lineError(i, "accountId", `${a.name} cannot be used in vouchers`);
    if (v.type !== "JOURNAL" && a.systemKey && jvOnly.has(a.systemKey)) throw lineError(i, "accountId", `${a.name} can be used only in a journal voucher`);
    const debit = money(dec(l.debit || "0")), credit = money(dec(l.credit || "0"));
    if (debit.gt(0) === credit.gt(0)) throw lineError(i, "debit", "Enter either a debit or a credit amount");
    const customerId = l.customerId || null, supplierId = l.supplierId || null;
    if (a.systemKey === "AR" && !customerId) throw lineError(i, "customerId", "Select the customer for Accounts Receivable");
    if (a.systemKey === "AP" && !supplierId) throw lineError(i, "supplierId", "Select the supplier for Accounts Payable");
    if (customerId && a.systemKey !== "AR") throw lineError(i, "customerId", "A customer goes only on an Accounts Receivable line");
    if (supplierId && a.systemKey !== "AP") throw lineError(i, "supplierId", "A supplier goes only on an Accounts Payable line");
    lines.push({ accountId: a.id, debit, credit, customerId, supplierId, memo: l.memo ?? null, isMoney: !!a.moneyAccount, systemKey: a.systemKey, moneyAccountId: a.moneyAccount?.id ?? null });
  });

  const money1 = lines.filter((l) => l.isMoney);
  if (v.type === "RECEIPT" || v.type === "PAYMENT") {
    const side = v.type === "RECEIPT" ? "debit" : "credit";
    if (money1.length !== 1 || !money1[0][side].gt(0)) {
      throw new AppError("VALIDATION_ERROR", v.type === "RECEIPT"
        ? "A receipt voucher debits exactly one cash, bank or mobile account; the other lines are credits"
        : "A payment voucher credits exactly one cash, bank or mobile account; the other lines are debits", { fieldErrors: { lines: ["Check the lines"] } });
    }
    lines.forEach((l, i) => {
      if (!l.isMoney && l[side].gt(0)) throw lineError(i, side, v.type === "RECEIPT" ? "Other lines of a receipt are credits" : "Other lines of a payment are debits");
    });
  }
  if (v.type === "CONTRA") {
    lines.forEach((l, i) => { if (!l.isMoney) throw lineError(i, "accountId", "A contra voucher moves money between cash, bank and mobile accounts only"); });
    const from = new Set(lines.filter((l) => l.credit.gt(0)).map((l) => l.accountId));
    if (lines.some((l) => l.debit.gt(0) && from.has(l.accountId))) throw new AppError("VALIDATION_ERROR", "The same account cannot be on both sides of a transfer", { fieldErrors: { lines: ["Use two different accounts"] } });
  }

  const totalDebit = lines.reduce((s, l) => s.plus(l.debit), new D(0));
  const totalCredit = lines.reduce((s, l) => s.plus(l.credit), new D(0));
  if (requireBalanced && !totalDebit.equals(totalCredit)) {
    throw new AppError("VALIDATION_ERROR", `Debits (${formatBDT(moneyStr(totalDebit))}) and credits (${formatBDT(moneyStr(totalCredit))}) must be equal`, { fieldErrors: { lines: ["Not balanced"] } });
  }
  return { lines, totalDebit, totalCredit };
}

async function assertParties(db: Tx | typeof prisma, lines: CheckedLine[]) {
  const cust = [...new Set(lines.map((l) => l.customerId).filter((x): x is string => !!x))];
  const sup = [...new Set(lines.map((l) => l.supplierId).filter((x): x is string => !!x))];
  if (cust.length && (await db.customer.count({ where: { id: { in: cust } } })) !== cust.length) throw rule("A selected customer does not exist");
  if (sup.length && (await db.supplier.count({ where: { id: { in: sup } } })) !== sup.length) throw rule("A selected supplier does not exist");
}

const lineData = (lines: CheckedLine[]) => lines.map((l, i) => ({
  lineNo: i + 1, accountId: l.accountId, debit: moneyStr(l.debit), credit: moneyStr(l.credit), customerId: l.customerId, supplierId: l.supplierId, memo: l.memo,
}));

// ───────────────────────────── Drafts ─────────────────────────────

export async function createVoucher(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(voucherSchema, raw);
  assertNotFuture(v.date);
  const { lines, totalDebit } = await checkLines(prisma, v, false);
  await assertParties(prisma, lines);
  return withTx(async (tx) => {
    const created = await tx.voucher.create({
      data: { type: v.type, date: isoToDbDate(v.date), narration: v.narration, reference: v.reference ?? null, amount: moneyStr(totalDebit), createdById: actor.user.id, lines: { create: lineData(lines) } },
    });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "Voucher", entityId: created.id, after: { type: v.type, date: v.date, amount: moneyStr(totalDebit), lines: lines.length }, ...meta });
    return { id: created.id, status: created.status };
  });
}

async function lockVoucher(tx: Tx, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "transactions" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw notFound("Voucher");
  return tx.voucher.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { lineNo: "asc" } } } });
}

export async function updateVoucher(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(voucherSchema, raw);
  assertNotFuture(v.date);
  const { lines, totalDebit } = await checkLines(prisma, v, false);
  await assertParties(prisma, lines);
  return withTx(async (tx) => {
    const before = await lockVoucher(tx, id);
    if (before.status !== "DRAFT") throw rule("Only a draft voucher can be edited");
    await tx.voucherLine.deleteMany({ where: { voucherId: id } });
    await tx.voucher.update({
      where: { id },
      data: { type: v.type, date: isoToDbDate(v.date), narration: v.narration, reference: v.reference ?? null, amount: moneyStr(totalDebit), lines: { create: lineData(lines) } },
    });
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "Voucher", entityId: id, before: { type: before.type, date: dbDateToISO(before.date), amount: before.amount.toString() }, after: { type: v.type, date: v.date, amount: moneyStr(totalDebit) }, ...meta });
    return { id, status: "DRAFT" };
  });
}

export async function deleteVoucher(actor: AuthContext, id: string, meta: Meta) {
  let files: RemovedFile[] = [];
  const result = await withTx(async (tx) => {
    const v = await lockVoucher(tx, id);
    if (v.status !== "DRAFT") throw rule("Only a draft voucher can be deleted; reverse a posted one");
    files = await removeAllAttachments(tx, "VOUCHER", id);
    await tx.voucher.delete({ where: { id } });
    await audit(tx, { userId: actor.user.id, action: "DELETE", entity: "Voucher", entityId: id, before: { type: v.type, date: dbDateToISO(v.date), amount: v.amount.toString(), attachments: files.map((f) => f.fileName) }, ...meta });
    return { id, deleted: true };
  });
  await removeFiles(files);
  return result;
}

// ───────────────────────────── Posting ─────────────────────────────

const asInput = (v: { type: VoucherType; lines: { accountId: string; debit: { toString(): string }; credit: { toString(): string }; customerId: string | null; supplierId: string | null; memo: string | null }[] }) => ({
  type: v.type,
  lines: v.lines.map((l) => ({ accountId: l.accountId, debit: l.debit.toString(), credit: l.credit.toString(), customerId: l.customerId, supplierId: l.supplierId, memo: l.memo })),
});

/** D1 / C1 / C2: a JV above the threshold, or touching Opening Balance Equity, needs approval. */
async function approvalReason(tx: Tx, type: VoucherType, total: Dec, lines: CheckedLine[]) {
  if (type !== "JOURNAL") return null;
  if (lines.some((l) => l.systemKey === "OPENING_EQUITY")) return "it uses Opening Balance Equity (3900)";
  const threshold = await approvalThreshold(tx);
  return total.gt(threshold) ? `it is above ${formatBDT(moneyStr(threshold))}` : null;
}

export type PostVoucherResult =
  | { id: string; status: "POSTED"; voucherNo: string }
  | { id: string; status: "PENDING_APPROVAL"; approvalId: string; why: string };

export async function postVoucher(actor: AuthContext, id: string, raw: unknown, meta: Meta): Promise<PostVoucherResult> {
  const opts = parseInput(postSchema, raw ?? {});
  return withTx(async (tx) => {
    const v = await lockVoucher(tx, id);
    if (v.status === "PENDING_APPROVAL") throw rule("This voucher is waiting for approval");
    if (v.status !== "DRAFT") throw rule(`This voucher is already ${v.status.toLowerCase()}`);
    assertNotFuture(dbDateToISO(v.date));
    const { lines, totalDebit } = await checkLines(tx, asInput(v), true);
    if (!totalDebit.gt(0)) throw rule("The voucher has no amount");
    const why = await approvalReason(tx, v.type, totalDebit, lines);
    if (why) {
      const r = await requestApprovalIn(tx, actor, {
        type: "JOURNAL_VOUCHER", entity: "Voucher", entityId: id,
        reason: `Journal voucher of ${formatBDT(moneyStr(totalDebit))} dated ${dbDateToISO(v.date)} needs approval because ${why}: ${v.narration}`,
        payload: { amount: moneyStr(totalDebit), overdrawReason: opts?.overdraw?.reason ?? null },
      }, meta);
      await tx.voucher.update({ where: { id }, data: { status: "PENDING_APPROVAL", submittedById: actor.user.id, submittedAt: new Date() } });
      return { id, status: "PENDING_APPROVAL" as const, approvalId: r.id, why };
    }
    const voucherNo = await postVoucherIn(tx, actor, v, lines, totalDebit, { approvalRequestId: null, overdrawReason: opts?.overdraw?.reason ?? null }, meta);
    return { id, status: "POSTED" as const, voucherNo };
  });
}

async function postVoucherIn(
  tx: Tx, actor: AuthContext, v: { id: string; type: VoucherType; date: Date; narration: string; reference: string | null; submittedById: string | null },
  lines: CheckedLine[], total: Dec, opts: { approvalRequestId: string | null; overdrawReason: string | null }, meta: Meta,
) {
  const dateISO = dbDateToISO(v.date);
  const outflows = lines.filter((l) => l.moneyAccountId && l.credit.gt(0)).map((l) => ({ moneyAccountId: l.moneyAccountId!, amount: l.credit }));
  await assertParties(tx, lines);
  if (outflows.length) {
    await assertFundsAvailable(tx, actor, { date: dateISO, outflows, document: VOUCHER_LABEL[v.type], entity: "Voucher", entityId: v.id, override: { reason: opts.overdrawReason }, meta });
  }
  const voucherNo = await nextDocNumber(tx, DOC_TYPE[v.type], dateISO);
  const je = await postJournal(tx, {
    date: dateISO, source: "VOUCHER", sourceId: v.id, userId: actor.user.id, approvalRequestId: opts.approvalRequestId,
    narration: `${voucherNo}: ${v.narration}${v.reference ? ` (ref ${v.reference})` : ""}`,
    lines: lines.map((l) => ({ account: { id: l.accountId }, debit: l.debit, credit: l.credit, customerId: l.customerId, supplierId: l.supplierId, memo: l.memo })),
  });
  await tx.voucher.update({
    where: { id: v.id },
    data: {
      status: "POSTED", voucherNo, journalEntryId: je.id, amount: moneyStr(total), postedById: actor.user.id, postedAt: new Date(),
      approvalRequestId: opts.approvalRequestId, approvedById: opts.approvalRequestId ? actor.user.id : null,
      submittedById: v.submittedById ?? actor.user.id, submittedAt: v.submittedById ? undefined : new Date(),
    },
  });
  await audit(tx, { userId: actor.user.id, action: "POST", entity: "Voucher", entityId: v.id, after: { voucherNo, entryNo: je.entryNo, amount: moneyStr(total), approvalRequestId: opts.approvalRequestId }, ...meta });
  return voucherNo;
}

/** Approvals screen: decide a JOURNAL_VOUCHER request. Approval posts it; rejection returns it to draft. */
export async function decideJournalVoucher(actor: AuthContext, approvalId: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  return withTx(async (tx) => {
    const req = await tx.approvalRequest.findUnique({ where: { id: approvalId } });
    if (!req) throw notFound("Approval request");
    const v = await lockVoucher(tx, req.entityId);
    if (v.status !== "PENDING_APPROVAL") throw rule("This voucher is no longer waiting for approval");
    if (v.createdById === actor.user.id || v.submittedById === actor.user.id) throw forbidden("You prepared this voucher, so another user must decide its approval");
    if (!can(actor, "accounting", "APPROVE")) throw forbidden("Approving journal vouchers needs the accounting approve permission");
    const updated = await decideApprovalIn(tx, actor, approvalId, decision, note ?? undefined, meta);
    if (decision === "REJECTED") {
      await tx.voucher.update({ where: { id: v.id }, data: { status: "DRAFT", submittedById: null, submittedAt: null } });
      return updated;
    }
    const { lines, totalDebit } = await checkLines(tx, asInput(v), true);
    const payload = (updated.payload ?? {}) as { overdrawReason?: string | null };
    await postVoucherIn(tx, actor, v, lines, totalDebit, { approvalRequestId: updated.id, overdrawReason: payload.overdrawReason ?? null }, meta);
    return updated;
  });
}

// ───────────────────────────── Reading ─────────────────────────────

export async function listVouchers(q: ListQuery & { type?: string; status?: string; from?: string; to?: string }) {
  const where: Prisma.VoucherWhereInput = {
    ...(q.type ? { type: q.type as VoucherType } : {}),
    ...(q.status ? { status: q.status as never } : {}),
    ...(q.from || q.to ? { date: { ...(q.from ? { gte: isoToDbDate(q.from) } : {}), ...(q.to ? { lte: isoToDbDate(q.to) } : {}) } } : {}),
    ...(q.search ? { OR: [{ voucherNo: { contains: q.search, mode: "insensitive" } }, { narration: { contains: q.search, mode: "insensitive" } }, { reference: { contains: q.search, mode: "insensitive" } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.voucher.findMany({ where, orderBy: [{ date: "desc" }, { createdAt: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.voucher.count({ where }),
  ]);
  return { rows: rows.map((r) => ({ ...r, amount: moneyStr(r.amount.toString()) })), total };
}

export async function getVoucher(id: string) {
  const v = await prisma.voucher.findUnique({
    where: { id },
    include: {
      lines: { orderBy: { lineNo: "asc" }, include: { account: { select: { code: true, name: true } }, customer: { select: { name: true, code: true } }, supplier: { select: { companyName: true, code: true } } } },
      journalEntry: { select: { entryNo: true } },
    },
  });
  if (!v) throw notFound("Voucher");
  const userIds = [v.createdById, v.submittedById, v.postedById, v.approvedById, v.reversedById].filter((x): x is string => !!x);
  const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } });
  const name = (uid: string | null) => users.find((u) => u.id === uid)?.fullName ?? null;
  const approvals = await prisma.approvalRequest.findMany({
    where: { entity: "Voucher", entityId: id }, orderBy: { createdAt: "asc" },
    include: { requestedBy: { select: { fullName: true } }, decidedBy: { select: { fullName: true } } },
  });
  const reversal = v.reversalEntryId ? await prisma.journalEntry.findUnique({ where: { id: v.reversalEntryId }, select: { entryNo: true, date: true } }) : null;
  const totalDebit = v.lines.reduce((s, l) => s.plus(dec(l.debit.toString())), new D(0));
  const totalCredit = v.lines.reduce((s, l) => s.plus(dec(l.credit.toString())), new D(0));
  return {
    ...v,
    amount: moneyStr(v.amount.toString()),
    lines: v.lines.map((l) => ({ ...l, debit: moneyStr(l.debit.toString()), credit: moneyStr(l.credit.toString()) })),
    totalDebit: moneyStr(totalDebit), totalCredit: moneyStr(totalCredit), balanced: totalDebit.equals(totalCredit) && totalDebit.gt(0),
    createdBy: name(v.createdById), submittedBy: name(v.submittedById), postedBy: name(v.postedById), approvedBy: name(v.approvedById), reversedBy: name(v.reversedById),
    approvals, reversal,
    reversalRule: v.status === "POSTED" ? await reversalInfo("Voucher", id, v.amount) : null,
  };
}

/** Everything the voucher form needs: allowed accounts (flags let the form filter by type) and parties. */
export async function voucherFormOptions(keepAccountIds: string[] = []) {
  const [accounts, customers, suppliers] = await Promise.all([
    accountOptions("jv", keepAccountIds),
    prisma.customer.findMany({ where: { status: "ACTIVE", isWalkIn: false }, select: { id: true, code: true, name: true }, orderBy: { name: "asc" } }),
    prisma.supplier.findMany({ where: { status: "ACTIVE" }, select: { id: true, code: true, companyName: true }, orderBy: { companyName: "asc" } }),
  ]);
  return {
    accounts,
    customers: customers.map((c) => ({ id: c.id, name: `${c.name} (${c.code})` })),
    suppliers: suppliers.map((s) => ({ id: s.id, name: `${s.companyName} (${s.code})` })),
  };
}
