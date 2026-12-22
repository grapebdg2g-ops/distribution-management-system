import "server-only";
import { prisma, withTx, type Db, type Tx } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import { can, type AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { nextDocNumber } from "../../posting/numbering";
import { postJournal, reverseJournal } from "../../posting/journal";
import { assertNotFuture } from "../purchases/service";
import { decideApprovalIn, requestApproval, requestApprovalIn } from "../approvals/service";
import { approvalThreshold, reversalDate } from "../accounting/reversals";
import type { RepScope } from "./scope";
import { auditRefusal, lockRep, repBalance } from "./ledger";
import type { SrReverseResult } from "./field-collections";
import { srAdjustmentSchema, srReverseSchema } from "@/lib/validation/field-cash";
import { dec, formatBDT, money, moneyStr, type Dec } from "@/lib/money";
import { dbDateToISO, isoToDbDate } from "@/lib/dates";
import type { SrDocStatus } from "@/generated/prisma/enums";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * SR/DSR cash-shortage write-offs and commission offsets (docs/PHASE5_PLAN.md M2; P5-Q7, B3, B7).
 *
 *  - A shortage stays on the rep's SR Receivable until it is deposited, offset or written off.
 *  - Write-off: Dr 6860 SR/DSR Cash Shortage Write-off / Cr 1250 SR/DSR Receivable (rep).
 *  - Offset:    Dr 2300 Commission Payable (rep) / Cr 1250 SR/DSR Receivable (rep), never above either balance.
 *  - Requested by an sr:POST user as PENDING with an approval request; another user holding sr:APPROVE and
 *    accounting:APPROVE approves (it posts in the same transaction, on its own date) or rejects it. Never edited or
 *    deleted. The database enforces the same (migration 20261220000300).
 */

export type AdjustmentKind = "writeOff" | "offset";

const CONF = {
  writeOff: { entity: "SrWriteOff", type: "SR_SHORTAGE_WRITE_OFF", docType: "SR_WRITE_OFF", source: "SR_WRITE_OFF", label: "Shortage write-off",
    reversalType: "SR_WRITE_OFF_REVERSAL", reversalDocType: "SR_WRITE_OFF_REVERSAL", what: "this write-off" },
  offset: { entity: "CommissionOffset", type: "COMMISSION_OFFSET", docType: "COMMISSION_OFFSET", source: "COMMISSION_OFFSET", label: "Commission offset",
    reversalType: "COMMISSION_OFFSET_REVERSAL", reversalDocType: "COMMISSION_OFFSET_REVERSAL", what: "this commission offset" },
} as const;

export const ADJUSTMENT_ENTITIES: Record<string, AdjustmentKind> = { SrWriteOff: "writeOff", CommissionOffset: "offset" };

type Doc = {
  id: string; no: string; date: Date; repId: string; amount: { toString(): string }; reason: string; status: string; createdById: string;
  decidedById: string | null; journalEntryId: string | null;
};

async function loadDoc(db: Tx | typeof prisma, kind: AdjustmentKind, id: string, lock: boolean): Promise<Doc | null> {
  if (lock) {
    const rows = kind === "writeOff"
      ? await (db as Tx).$queryRaw<{ id: string }[]>`SELECT "id" FROM "sr_write_offs" WHERE "id" = ${id} FOR UPDATE`
      : await (db as Tx).$queryRaw<{ id: string }[]>`SELECT "id" FROM "commission_offsets" WHERE "id" = ${id} FOR UPDATE`;
    if (!rows.length) return null;
  }
  if (kind === "writeOff") {
    const d = await db.srWriteOff.findUnique({ where: { id } });
    return d && { ...d, no: d.writeOffNo };
  }
  const d = await db.commissionOffset.findUnique({ where: { id } });
  return d && { ...d, no: d.offsetNo };
}

/** What the rep can have settled: the SR Receivable (and, for an offset, the commission payable too). */
async function limits(tx: Tx, kind: AdjustmentKind, repId: string, amount: Dec) {
  const held = await repBalance(tx, repId, "SR_RECEIVABLE");
  if (amount.gt(held)) throw new AppError("VALIDATION_ERROR", `The SR / DSR holds ${formatBDT(moneyStr(held))} on SR / DSR Receivable; the amount cannot be more`, { fieldErrors: { amount: [`At most ${formatBDT(moneyStr(held))}`] } });
  if (kind === "offset") {
    const owed = await repBalance(tx, repId, "COMMISSION_PAYABLE");
    if (amount.gt(owed)) throw new AppError("VALIDATION_ERROR", `The SR / DSR's commission payable is ${formatBDT(moneyStr(owed))}; the offset cannot be more`, { fieldErrors: { amount: [`At most ${formatBDT(moneyStr(owed))}`] } });
  }
}

export async function requestAdjustment(actor: AuthContext, kind: AdjustmentKind, raw: unknown, meta: Meta) {
  const v = parseInput(srAdjustmentSchema, raw);
  assertNotFuture(v.date);
  const c = CONF[kind];
  const amount = money(dec(v.amount));
  return withTx(async (tx) => {
    await lockRep(tx, v.repId);
    const rep = await tx.salesRepresentative.findUniqueOrThrow({ where: { id: v.repId }, include: { employee: { select: { name: true } } } });
    await limits(tx, kind, v.repId, amount);
    const no = await nextDocNumber(tx, c.docType, v.date);
    const data = { date: isoToDbDate(v.date), repId: v.repId, amount: moneyStr(amount), reason: v.reason, createdById: actor.user.id };
    const doc = kind === "writeOff" ? await tx.srWriteOff.create({ data: { ...data, writeOffNo: no } }) : await tx.commissionOffset.create({ data: { ...data, offsetNo: no } });
    const req = await requestApprovalIn(tx, actor, {
      type: c.type, entity: c.entity, entityId: doc.id,
      reason: `${c.label} ${no} for ${rep.employee.name} (${rep.code}), ${formatBDT(moneyStr(amount))}: ${v.reason}`,
      payload: { docNo: no, amount: moneyStr(amount), repId: v.repId },
    }, meta);
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: c.entity, entityId: doc.id, after: { no, repId: v.repId, date: v.date, amount: moneyStr(amount), reason: v.reason, approvalId: req.id }, ...meta });
    return { id: doc.id, no, status: "PENDING" as const, approvalId: req.id };
  });
}

/** Approvals inbox: approve (posts the journal in the same transaction) or reject a write-off / offset. */
export async function decideAdjustment(actor: AuthContext, approvalId: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  return withTx(async (tx) => {
    const updated = await decideApprovalIn(tx, actor, approvalId, decision, note ?? undefined, meta);
    const kind = ADJUSTMENT_ENTITIES[updated.entity];
    if (!kind) throw new AppError("INTERNAL", "Not a write-off or commission offset request");
    const c = CONF[kind];
    const d = await loadDoc(tx, kind, updated.entityId, true);
    if (!d) throw notFound(c.label);
    if (d.status !== "PENDING") throw rule(`${d.no} is already ${d.status.toLowerCase()}`);
    const decided = { approvalId: updated.id, decidedById: actor.user.id, decidedAt: new Date() };
    if (decision === "REJECTED") {
      if (kind === "writeOff") await tx.srWriteOff.update({ where: { id: d.id }, data: { status: "REJECTED", ...decided } });
      else await tx.commissionOffset.update({ where: { id: d.id }, data: { status: "REJECTED", ...decided } });
      await audit(tx, { userId: actor.user.id, action: "REJECT", entity: c.entity, entityId: d.id, after: { no: d.no, note }, ...meta });
      return updated;
    }
    const amount = dec(d.amount.toString());
    await lockRep(tx, d.repId);
    await limits(tx, kind, d.repId, amount);
    const rep = await tx.salesRepresentative.findUniqueOrThrow({ where: { id: d.repId }, include: { employee: { select: { name: true } } } });
    const je = await postJournal(tx, {
      date: dbDateToISO(d.date), source: c.source, sourceId: d.id, userId: actor.user.id, approvalRequestId: updated.id,
      narration: `${c.label} ${d.no}: ${rep.employee.name} (${rep.code}): ${d.reason}`,
      lines: [
        kind === "writeOff" ? { account: { key: "SR_SHORTAGE_WRITE_OFF" }, debit: amount } : { account: { key: "COMMISSION_PAYABLE" }, debit: amount, salesRepId: d.repId },
        { account: { key: "SR_RECEIVABLE" }, credit: amount, salesRepId: d.repId },
      ],
    });
    if (kind === "writeOff") await tx.srWriteOff.update({ where: { id: d.id }, data: { status: "POSTED", ...decided, journalEntryId: je.id } });
    else await tx.commissionOffset.update({ where: { id: d.id }, data: { status: "POSTED", ...decided, journalEntryId: je.id } });
    await audit(tx, { userId: actor.user.id, action: "POST", entity: c.entity, entityId: d.id, after: { no: d.no, entryNo: je.entryNo, amount: moneyStr(amount), approvalId: updated.id, requestedById: d.createdById }, ...meta });
    return updated;
  });
}

export type AdjustmentListQuery = ListQuery & { status?: string; repId?: string };

export async function listAdjustments(kind: AdjustmentKind, q: AdjustmentListQuery, scope: RepScope = null) {
  const status = q.status === "PENDING" || q.status === "POSTED" || q.status === "REJECTED" ? (q.status as SrDocStatus) : undefined;
  const where = {
    AND: [scope ? { repId: scope.repId } : {}, {
      ...(status ? { status } : {}),
      ...(q.repId ? { repId: q.repId } : {}),
    }],
  };
  const include = {
    rep: { select: { id: true, code: true, type: true, status: true, employee: { select: { name: true } } } }, journalEntry: { select: { entryNo: true } },
    reversal: { select: { id: true, reversalNo: true, date: true, reason: true, reversedById: true, approvalId: true, reversalEntry: { select: { entryNo: true } } } },
  } as const;
  const args = { where, include, orderBy: [{ date: "desc" as const }, { createdAt: "desc" as const }], skip: (q.page - 1) * q.pageSize, take: q.pageSize };
  const [rows, total] = kind === "writeOff"
    ? await Promise.all([prisma.srWriteOff.findMany(args).then((r) => r.map((x) => ({ ...x, no: x.writeOffNo }))), prisma.srWriteOff.count({ where })])
    : await Promise.all([prisma.commissionOffset.findMany(args).then((r) => r.map((x) => ({ ...x, no: x.offsetNo }))), prisma.commissionOffset.count({ where })]);
  const ids = [...new Set(rows.flatMap((r) => [r.createdById, r.decidedById, r.reversal?.reversedById]).filter((x): x is string => !!x))];
  const users = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  const pending = await prisma.approvalRequest.findMany({ where: { entity: CONF[kind].entity, entityId: { in: rows.map((r) => r.id) }, status: "PENDING" }, select: { id: true, entityId: true, type: true } });
  const pendingOf = new Map(pending.filter((p) => p.type === CONF[kind].type).map((p) => [p.entityId, p.id]));
  const pendingReversalOf = new Map(pending.filter((p) => p.type === CONF[kind].reversalType).map((p) => [p.entityId, p.id]));
  const threshold = await approvalThreshold(prisma);
  return {
    rows: rows.map((r) => ({
      ...r, createdByName: users.get(r.createdById) ?? "", decidedByName: r.decidedById ? users.get(r.decidedById) ?? "" : null, pendingApprovalId: pendingOf.get(r.id) ?? null,
      reversedByName: r.reversal ? users.get(r.reversal.reversedById) ?? "" : null, pendingReversalId: pendingReversalOf.get(r.id) ?? null,
      reversalNeedsApproval: dec(r.amount.toString()).gt(threshold),
    })),
    threshold: moneyStr(threshold),
    total,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// R1 (docs/PHASE5_PLAN.md §1.4c, §18): reversal of a POSTED write-off / offset through a separate compensating
// document (sr_adjustment_reversals). The original row and its posting date never change; the reversal is the
// mirror of the original's journal, dated by the Phase 4 D8 rule. Needs sr:APPROVE + accounting:APPROVE and a reason.
// ≤ posting.journalApprovalThreshold: direct, never by the original poster (the approver whose decision posted it);
// > threshold: an approval request decided by another user with both permissions (O1 preserved). Refused while the
// rep is inactive. Every attempt and outcome is audited. The database enforces the same (migration 20261220000500).
// ---------------------------------------------------------------------------------------------------------------

async function reversalOf(db: Tx | typeof prisma, kind: AdjustmentKind, id: string) {
  return db.srAdjustmentReversal.findFirst({ where: kind === "writeOff" ? { writeOffId: id } : { offsetId: id }, select: { id: true, reversalNo: true } });
}

export async function assertRepActive(db: Tx | typeof prisma, repId: string) {
  const rep = await db.salesRepresentative.findUniqueOrThrow({ where: { id: repId }, select: { status: true, code: true, employee: { select: { name: true } } } });
  if (rep.status !== "ACTIVE") throw rule(`${rep.employee.name} (${rep.code}) is inactive; reactivate the SR / DSR before reversing (decision R1)`, { code: "REP_INACTIVE" });
}

export async function reverseAdjustment(actor: AuthContext, kind: AdjustmentKind, id: string, raw: unknown, meta: Meta): Promise<SrReverseResult> {
  const v = parseInput(srReverseSchema, raw);
  const c = CONF[kind];
  return auditRefusal(actor, { action: "REVERSE_REFUSED", entity: c.entity, entityId: id, details: { reason: v.reason } }, meta, async () => {
    if (!can(actor, "sr", "APPROVE") || !can(actor, "accounting", "APPROVE")) throw forbidden(`Reversing ${c.what} needs both the SR approve and the accounting approve permission`);
    const d = await loadDoc(prisma, kind, id, false);
    if (!d) throw notFound(c.label);
    if (d.status !== "POSTED") throw rule(`Only a posted ${c.label.toLowerCase()} can be reversed; ${d.no} is ${d.status.toLowerCase()}`);
    const done = await reversalOf(prisma, kind, id);
    if (done) throw rule(`${d.no} is already reversed by ${done.reversalNo}`);
    const pending = await prisma.approvalRequest.findFirst({ where: { type: c.reversalType, entity: c.entity, entityId: id, status: "PENDING" } });
    if (pending) throw rule(`A reversal of ${d.no} is already waiting for approval`);
    await assertRepActive(prisma, d.repId);
    const threshold = await approvalThreshold(prisma);
    const amount = dec(d.amount.toString());
    if (amount.gt(threshold)) {
      const r = await requestApproval(actor, {
        type: c.reversalType, entity: c.entity, entityId: id,
        reason: `Reverse ${c.label.toLowerCase()} ${d.no} (${formatBDT(moneyStr(amount))}): ${v.reason}`,
        payload: { reason: v.reason, amount: moneyStr(amount), docNo: d.no },
      }, meta);
      await audit(prisma, { userId: actor.user.id, action: "REVERSE_REQUESTED", entity: c.entity, entityId: id, after: { no: d.no, reason: v.reason, approvalId: r.id, threshold: moneyStr(threshold), authorization: await authorizationEvidence(prisma, actor.user.id) }, ...meta });
      return { status: "PENDING_APPROVAL" as const, id, approvalId: r.id, threshold: moneyStr(threshold) };
    }
    if (d.decidedById === actor.user.id) throw forbidden(`You posted ${d.no} (your approval posted it), so another entitled user must reverse it (decision R1)`);
    return withTx(async (tx) => ({ status: "REVERSED" as const, id, ...(await applyAdjustmentReversal(tx, actor, kind, id, { reason: v.reason, approvalRequestId: null }, meta)) }));
  });
}

/**
 * Authorization evidence for a reversal audit entry (owner approval of 17-12-2026, Step 3R follow-up): the values in
 * force at the moment of the action, read in the acting transaction with the same database functions the reversal
 * guard uses (migration 20261220000500). Stored once in the immutable audit entry; never reconstructed later.
 */
export async function authorizationEvidence(db: Db, userId: string) {
  const [r] = await (db as Tx).$queryRaw<{ threshold: string; sr: boolean; acc: boolean; admin: boolean; at: Date }[]>`
    SELECT dms_approval_threshold()::text AS threshold,
           dms_approver_can(${userId}, 'sr', 'APPROVE') AS sr,
           dms_approver_can(${userId}, 'accounting', 'APPROVE') AS acc,
           EXISTS (SELECT 1 FROM "users" u JOIN "roles" r ON r."id" = u."roleId" WHERE u."id" = ${userId} AND r."code" = 'SUPER_ADMIN') AS admin,
           clock_timestamp() AS at`;
  return {
    actorId: userId,
    at: r.at.toISOString(),
    threshold: moneyStr(money(r.threshold)),
    permissions: { "sr:APPROVE": r.sr, "accounting:APPROVE": r.acc, superAdmin: r.admin },
  };
}

export async function applyAdjustmentReversal(tx: Tx, actor: AuthContext, kind: AdjustmentKind, id: string, opts: { reason: string; approvalRequestId: string | null }, meta: Meta) {
  const c = CONF[kind];
  const d = await loadDoc(tx, kind, id, true);
  if (!d) throw notFound(c.label);
  if (d.status !== "POSTED" || !d.journalEntryId) throw rule(`Only a posted ${c.label.toLowerCase()} can be reversed`);
  const done = await reversalOf(tx, kind, id);
  if (done) throw rule(`${d.no} is already reversed by ${done.reversalNo}`);
  const threshold = await approvalThreshold(tx);
  const amount = dec(d.amount.toString());
  if (amount.gt(threshold) && !opts.approvalRequestId) {
    throw new AppError("BUSINESS_RULE", `Reversals above ${formatBDT(moneyStr(threshold))} need approval by another user`, { code: "APPROVAL_REQUIRED" });
  }
  await lockRep(tx, d.repId);
  await assertRepActive(tx, d.repId);
  const date = await reversalDate(tx, dbDateToISO(d.date)); // §18.3 point 2 (D8); the original keeps its date
  const reversalNo = await nextDocNumber(tx, c.reversalDocType, date);
  const rev = await reverseJournal(tx, d.journalEntryId, { date, reason: `${c.label} ${d.no} reversed by ${reversalNo}: ${opts.reason}`, userId: actor.user.id, approvalRequestId: opts.approvalRequestId });
  const row = await tx.srAdjustmentReversal.create({
    data: {
      reversalNo, date: isoToDbDate(date), ...(kind === "writeOff" ? { writeOffId: id } : { offsetId: id }), repId: d.repId,
      amount: moneyStr(amount), reason: opts.reason, reversalEntryId: rev.id, approvalId: opts.approvalRequestId, reversedById: actor.user.id,
    },
  });
  await audit(tx, {
    userId: actor.user.id, action: "REVERSE", entity: c.entity, entityId: id,
    after: { no: d.no, reversalId: row.id, reversalNo, date, reason: opts.reason, reversalEntryNo: rev.entryNo, path: opts.approvalRequestId ? "request" : "direct", approvalRequestId: opts.approvalRequestId, originalPosterId: d.decidedById, originalDate: dbDateToISO(d.date),
      // The reverser; on the request path the approver whose decision applies the reversal.
      authorization: await authorizationEvidence(tx, actor.user.id) },
    ...meta,
  });
  return { date, reversalId: row.id, reversalNo };
}

export async function decideAdjustmentReversal(actor: AuthContext, approvalId: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  const req = await prisma.approvalRequest.findUnique({ where: { id: approvalId }, select: { entity: true, entityId: true } });
  if (!req) throw notFound("Approval request");
  // R1 (7): a refused decision (rights, maker = checker, inactive rep, already reversed …) is audited too.
  return auditRefusal(actor, { action: "REVERSE_REFUSED", entity: req.entity, entityId: req.entityId, details: { approvalId, decision } }, meta, () => withTx(async (tx) => {
    const updated = await decideApprovalIn(tx, actor, approvalId, decision, note ?? undefined, meta);
    const kind = ADJUSTMENT_ENTITIES[updated.entity];
    if (!kind) throw new AppError("INTERNAL", "Not a write-off or commission offset reversal request");
    if (decision === "APPROVED") {
      const payload = (updated.payload ?? {}) as { reason?: string };
      await applyAdjustmentReversal(tx, actor, kind, updated.entityId, { reason: payload.reason || updated.reason, approvalRequestId: updated.id }, meta);
    } else {
      await audit(tx, { userId: actor.user.id, action: "REVERSE_REJECTED", entity: CONF[kind].entity, entityId: updated.entityId, after: { approvalId: updated.id, note, authorization: await authorizationEvidence(tx, actor.user.id) }, ...meta });
    }
    return updated;
  }));
}
