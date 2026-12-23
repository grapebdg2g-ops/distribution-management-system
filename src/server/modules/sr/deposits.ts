import "server-only";
import { randomUUID } from "node:crypto";
import { prisma, withTx, Prisma, type Tx } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import { can, type AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { nextDocNumber } from "../../posting/numbering";
import { postJournal, reverseJournal } from "../../posting/journal";
import { assertFundsAvailable } from "../../posting/funds";
import { assertNotFuture } from "../purchases/service";
import { approvalThreshold, reversalDate } from "../accounting/reversals";
import { decideApprovalIn, requestApproval } from "../approvals/service";
import type { RepScope } from "./scope";
import { auditRefusal, lockRep, repBalance } from "./ledger";
import type { SrReverseResult } from "./field-collections";
import { depositSchema, srReverseSchema } from "@/lib/validation/field-cash";
import { dec, formatBDT, money, moneyStr } from "@/lib/money";
import { dbDateToISO, isoToDbDate } from "@/lib/dates";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * SR/DSR deposits (docs/PHASE5_PLAN.md M2; owner decisions C3, D2). The rep hands in field cash: Dr the money account /
 * Cr 1250 SR/DSR Receivable (rep), posted at once by sr:POST and never above what the rep holds (rep row locked; the
 * database refuses a negative SR Receivable at commit). Reversal (Dr 1250 / Cr money account) needs sr:APPROVE and
 * accounting:APPROVE and a reason: at or below the approval threshold directly, never by the user who posted the
 * deposit; above it, a request decided by another entitled user. Date of the reversal: Phase 4 D8.
 */

export const DEPOSIT_ENTITY = "SrDeposit";

const repSelect = { select: { id: true, code: true, type: true, employee: { select: { name: true } } } } as const;

export async function createDeposit(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(depositSchema, raw);
  assertNotFuture(v.date);
  const amount = money(dec(v.amount));
  return withTx(async (tx) => {
    const acc = await tx.moneyAccount.findUnique({ where: { id: v.moneyAccountId } });
    if (!acc || !acc.isActive) throw new AppError("VALIDATION_ERROR", "Select an active money account", { fieldErrors: { moneyAccountId: ["Select an active account"] } });
    await lockRep(tx, v.repId);
    const rep = await tx.salesRepresentative.findUniqueOrThrow({ where: { id: v.repId }, include: { employee: { select: { name: true } } } });
    const held = await repBalance(tx, v.repId, "SR_RECEIVABLE");
    if (amount.gt(held)) {
      throw new AppError("VALIDATION_ERROR", `${rep.employee.name} holds ${formatBDT(moneyStr(held))} of collected cash; a deposit cannot be more than that`, { fieldErrors: { amount: [`At most ${formatBDT(moneyStr(held))}`] } });
    }
    const id = randomUUID();
    const depositNo = await nextDocNumber(tx, "SR_DEPOSIT", v.date);
    const je = await postJournal(tx, {
      date: v.date, source: "SR_DEPOSIT", sourceId: id, userId: actor.user.id,
      narration: `Deposit ${depositNo} by ${rep.employee.name} (${rep.code})${v.reference ? ` (ref ${v.reference})` : ""}`,
      lines: [
        { account: { id: acc.coaId }, debit: amount },
        { account: { key: "SR_RECEIVABLE" }, credit: amount, salesRepId: v.repId },
      ],
    });
    await tx.srDeposit.create({
      data: { id, depositNo, date: isoToDbDate(v.date), repId: v.repId, moneyAccountId: acc.id, amount: moneyStr(amount), reference: v.reference, note: v.note, journalEntryId: je.id, createdById: actor.user.id },
    });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: DEPOSIT_ENTITY, entityId: id, after: { depositNo, repId: v.repId, date: v.date, amount: moneyStr(amount), moneyAccount: acc.name, heldBefore: moneyStr(held) }, ...meta });
    return { id, depositNo };
  });
}

export async function reverseDeposit(actor: AuthContext, id: string, raw: unknown, meta: Meta): Promise<SrReverseResult> {
  const v = parseInput(srReverseSchema, raw);
  return auditRefusal(actor, { action: "REVERSE_REFUSED", entity: DEPOSIT_ENTITY, entityId: id, details: { reason: v.reason } }, meta, async () => {
    if (!can(actor, "sr", "APPROVE") || !can(actor, "accounting", "APPROVE")) throw forbidden("Reversing a deposit needs both the SR approve and the accounting approve permission");
    const d = await prisma.srDeposit.findUnique({ where: { id } });
    if (!d) throw notFound("Deposit");
    if (d.status !== "POSTED") throw rule(`${d.depositNo} is already reversed`);
    const pending = await prisma.approvalRequest.findFirst({ where: { type: "SR_DEPOSIT_REVERSAL", entity: DEPOSIT_ENTITY, entityId: id, status: "PENDING" } });
    if (pending) throw rule(`A reversal of ${d.depositNo} is already waiting for approval`);
    const threshold = await approvalThreshold(prisma);
    const amount = dec(d.amount.toString());
    if (amount.gt(threshold)) {
      const r = await requestApproval(actor, {
        type: "SR_DEPOSIT_REVERSAL", entity: DEPOSIT_ENTITY, entityId: id,
        reason: `Reverse deposit ${d.depositNo} (${formatBDT(moneyStr(amount))}): ${v.reason}`,
        payload: { reason: v.reason, overdrawReason: v.overdrawReason, amount: moneyStr(amount), docNo: d.depositNo },
      }, meta);
      return { status: "PENDING_APPROVAL" as const, id, approvalId: r.id, threshold: moneyStr(threshold) };
    }
    if (d.createdById === actor.user.id) throw forbidden("You posted this deposit, so another entitled user must reverse it (decision D2)");
    return withTx(async (tx) => ({ status: "REVERSED" as const, id, ...(await applyDepositReversal(tx, actor, id, { reason: v.reason, overdrawReason: v.overdrawReason, approvalRequestId: null }, meta)) }));
  });
}

export async function applyDepositReversal(tx: Tx, actor: AuthContext, id: string, opts: { reason: string; overdrawReason: string | null; approvalRequestId: string | null }, meta: Meta) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "sr_deposits" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw notFound("Deposit");
  const d = await tx.srDeposit.findUniqueOrThrow({ where: { id } });
  if (d.status !== "POSTED") throw rule(`${d.depositNo} is already reversed`);
  const threshold = await approvalThreshold(tx);
  if (dec(d.amount.toString()).gt(threshold) && !opts.approvalRequestId) {
    throw new AppError("BUSINESS_RULE", `Reversals above ${formatBDT(moneyStr(threshold))} need approval by another user`, { code: "APPROVAL_REQUIRED" });
  }
  const date = await reversalDate(tx, dbDateToISO(d.date));
  await lockRep(tx, d.repId);
  await assertFundsAvailable(tx, actor, {
    date, outflows: [{ moneyAccountId: d.moneyAccountId, amount: dec(d.amount.toString()) }],
    document: `Reversal of deposit ${d.depositNo}`, entity: DEPOSIT_ENTITY, entityId: id, override: { reason: opts.overdrawReason }, meta,
  });
  const rev = await reverseJournal(tx, d.journalEntryId, { date, reason: `Deposit ${d.depositNo} reversed: ${opts.reason}`, userId: actor.user.id, approvalRequestId: opts.approvalRequestId });
  await tx.srDeposit.update({
    where: { id },
    data: { status: "REVERSED", reversedById: actor.user.id, reversedAt: new Date(), reversalReason: opts.reason, reversalApprovalId: opts.approvalRequestId, reversalEntryId: rev.id },
  });
  await audit(tx, { userId: actor.user.id, action: "REVERSE", entity: DEPOSIT_ENTITY, entityId: id, after: { depositNo: d.depositNo, date, reason: opts.reason, reversalEntryNo: rev.entryNo, path: opts.approvalRequestId ? "request" : "direct", approvalRequestId: opts.approvalRequestId, originalPosterId: d.createdById }, ...meta });
  return { date };
}

export async function decideDepositReversal(actor: AuthContext, approvalId: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  return withTx(async (tx) => {
    const updated = await decideApprovalIn(tx, actor, approvalId, decision, note ?? undefined, meta);
    if (decision === "APPROVED") {
      const payload = (updated.payload ?? {}) as { reason?: string; overdrawReason?: string | null };
      await applyDepositReversal(tx, actor, updated.entityId, { reason: payload.reason || updated.reason, overdrawReason: payload.overdrawReason ?? null, approvalRequestId: updated.id }, meta);
    }
    return updated;
  });
}

export type DepositListQuery = ListQuery & { status?: string; repId?: string; from?: string; to?: string };

export async function listDeposits(q: DepositListQuery, scope: RepScope = null) {
  const s = q.search?.trim();
  const where: Prisma.SrDepositWhereInput = {
    AND: [scope ? { repId: scope.repId } : {}, {
      ...(q.status === "POSTED" || q.status === "REVERSED" ? { status: q.status } : {}),
      ...(q.repId ? { repId: q.repId } : {}),
      ...(s ? { OR: [{ depositNo: { contains: s, mode: "insensitive" } }, { reference: { contains: s, mode: "insensitive" } }] } : {}),
      ...(q.from || q.to ? { date: { ...(q.from ? { gte: isoToDbDate(q.from) } : {}), ...(q.to ? { lte: isoToDbDate(q.to) } : {}) } } : {}),
    }],
  };
  const [rows, total] = await Promise.all([
    prisma.srDeposit.findMany({ where, include: { rep: repSelect, moneyAccount: { select: { name: true } } }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.srDeposit.count({ where }),
  ]);
  return { rows, total };
}

export async function getDeposit(id: string, scope: RepScope = null) {
  const d = await prisma.srDeposit.findFirst({
    where: { id, ...(scope ? { repId: scope.repId } : {}) },
    include: { rep: repSelect, moneyAccount: { select: { name: true } }, journalEntry: { select: { entryNo: true } }, reversalEntry: { select: { entryNo: true } } },
  });
  if (!d) throw notFound("Deposit");
  const ids = [d.createdById, d.reversedById].filter((x): x is string => !!x);
  const users = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  const [threshold, pending] = await Promise.all([
    approvalThreshold(prisma),
    prisma.approvalRequest.findFirst({ where: { type: "SR_DEPOSIT_REVERSAL", entity: DEPOSIT_ENTITY, entityId: id, status: "PENDING" }, select: { id: true } }),
  ]);
  return {
    ...d, createdByName: users.get(d.createdById) ?? "", reversedByName: d.reversedById ? users.get(d.reversedById) ?? "" : null,
    reversal: { needsApproval: dec(d.amount.toString()).gt(threshold), threshold: moneyStr(threshold), pendingApprovalId: pending?.id ?? null },
  };
}
