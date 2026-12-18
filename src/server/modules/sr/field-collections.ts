import "server-only";
import { prisma, withTx, Prisma, type Tx } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import { can, type AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { nextDocNumber } from "../../posting/numbering";
import { reverseJournal } from "../../posting/journal";
import { assertNotFuture } from "../purchases/service";
import { createSalesPayment } from "../sales/payments";
import { refreshPaymentStatus, saleDues } from "../sales/dues";
import { assertNoRefundFromCollection } from "../sales/collections";
import { approvalThreshold, reversalDate } from "../accounting/reversals";
import { decideApprovalIn, requestApproval } from "../approvals/service";
import { activeRepId } from "./assignments";
import { scopeOf, type RepScope } from "./scope";
import { auditRefusal, lockRep, repBalance } from "./ledger";
import { cancelSchema, fieldCollectionSchema, srReverseSchema } from "@/lib/validation/field-cash";
import { dec, formatBDT, money, moneyStr } from "@/lib/money";
import { dbDateToISO, formatDate, isoToDbDate } from "@/lib/dates";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * Field collections (docs/PHASE5_PLAN.md M2; owner decisions B3, C1, C2, D1, E1, E2, F1).
 *
 *  entry    field_collections:CREATE — a Sales Representative for their own assigned customers, Admin / Accountant
 *           for any customer. The customer's assigned SR/DSR is recorded automatically (D1). PENDING: no journal.
 *  post     sr:POST, never by the user who entered it (C2); the customer must still be assigned to the entry rep (D1),
 *           otherwise posting is blocked. Dr 1250 SR/DSR Receivable (rep) / Cr 1200 AR (customer), through a money
 *           receipt allocated to invoices under the Phase 3 rules.
 *  cancel   a PENDING entry, by its creator or by any sr:POST user, with a reason (E2). Final.
 *  reverse  a POSTED collection: sr:APPROVE + accounting:APPROVE and a reason (E1); at or below the approval threshold
 *           directly, never by the user who posted it (F1); above it, a request decided by another entitled user.
 *           Refused when the rep's SR Receivable would go below zero (the deposit is reversed first).
 * The database enforces the same rules (migration 20261220000300).
 */

export const FIELD_COLLECTION_ENTITY = "FieldCollection";

const repSelect = { select: { id: true, code: true, type: true, employee: { select: { name: true } } } } as const;
const repLabel = (r: { code: string; employee: { name: string } } | null | undefined) => (r ? `${r.employee.name} (${r.code})` : "no SR/DSR");

async function lockEntry(tx: Tx, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "field_collections" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw notFound("Field collection");
  return tx.fieldCollection.findUniqueOrThrow({ where: { id }, include: { entryRep: repSelect, customer: { select: { name: true } } } });
}

/** Self-service accounts see the entries of their own rep and the entries they made (E2: still cancellable after a reassignment). */
function entryScope(scope: RepScope, userId: string): Prisma.FieldCollectionWhereInput {
  return scope ? { OR: [{ entryRepId: scope.repId }, { createdById: userId }] } : {};
}

// ───────────────────────────── Entry ─────────────────────────────

export async function createFieldCollection(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(fieldCollectionSchema, raw);
  assertNotFuture(v.date);
  const scope = scopeOf(actor);
  return withTx(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "customers" WHERE "id" = ${v.customerId} FOR UPDATE`;
    const customer = locked.length ? await tx.customer.findUnique({ where: { id: v.customerId } }) : null;
    const repId = customer ? await activeRepId(tx, customer.id) : null;
    // A self-service account cannot learn anything about a customer outside its scope.
    if (!customer || (scope && repId !== scope.repId)) {
      if (scope) throw notFound("Customer");
      throw new AppError("VALIDATION_ERROR", "Customer not found", { fieldErrors: { customerId: ["Customer not found"] } });
    }
    if (customer.isWalkIn) throw rule("The Walk-in Customer pays in full at the sale, so it has no field collections");
    if (customer.status !== "ACTIVE") throw new AppError("VALIDATION_ERROR", "This customer is inactive", { fieldErrors: { customerId: ["Customer is inactive"] } });
    if (!repId) throw rule("This customer has no assigned SR / DSR, so a field collection cannot be entered. Record an office collection, or assign an SR / DSR first.", { code: "NO_REP" });
    if (v.saleIds.length) {
      const open = new Set((await saleDues(tx, { customerId: customer.id, onlyOpen: true })).map((d) => d.id));
      if (v.saleIds.some((id) => !open.has(id))) throw new AppError("VALIDATION_ERROR", "A chosen invoice is not an open invoice of this customer", { fieldErrors: { saleIds: ["Not an open invoice"] } });
    }
    const entryNo = await nextDocNumber(tx, "FIELD_COLLECTION", v.date);
    const fc = await tx.fieldCollection.create({
      data: {
        entryNo, date: isoToDbDate(v.date), customerId: customer.id, amount: moneyStr(money(dec(v.amount))), entryRepId: repId,
        saleIds: v.saleIds, reference: v.reference, note: v.note, createdById: actor.user.id,
      },
    });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: FIELD_COLLECTION_ENTITY, entityId: fc.id, after: { entryNo, customerId: customer.id, date: v.date, amount: fc.amount.toString(), entryRepId: repId, saleIds: v.saleIds }, ...meta });
    return { id: fc.id, entryNo, status: fc.status };
  });
}

// ───────────────────────────── Posting ─────────────────────────────

export async function postFieldCollection(actor: AuthContext, id: string, meta: Meta) {
  let blocked: { entryRep: string; currentRep: string; since: string | null } | null = null;
  try {
    return await withTx(async (tx) => {
      const fc = await lockEntry(tx, id);
      if (fc.status !== "PENDING") throw rule(`This field collection is ${fc.status.toLowerCase()}; only a pending one can be posted`);
      if (fc.createdById === actor.user.id) throw forbidden("You entered this field collection, so another user with the post permission must post it");
      // D1: the customer is still assigned to the rep recorded at entry (customer row locked against a reassignment).
      await tx.$queryRaw`SELECT "id" FROM "customers" WHERE "id" = ${fc.customerId} FOR UPDATE`;
      const current = await tx.customerRepAssignment.findFirst({ where: { customerId: fc.customerId, endedAt: null }, include: { rep: repSelect } });
      if (current?.repId !== fc.entryRepId) {
        blocked = { entryRep: repLabel(fc.entryRep), currentRep: repLabel(current?.rep), since: current ? dbDateToISO(current.startedAt) : null };
        throw rule(
          `${fc.customer.name}'s SR / DSR changed after this entry: entered under ${blocked.entryRep}, now ${blocked.currentRep}${blocked.since ? ` (since ${formatDate(blocked.since)})` : ""}. ` +
          "Cancel this entry with a reason and enter a new one under the current assignment.",
          { code: "REP_CHANGED", entryRep: blocked.entryRep, currentRep: blocked.currentRep, since: blocked.since },
        );
      }
      const receipt = await createSalesPayment(tx, actor, {
        customerId: fc.customerId, date: dbDateToISO(fc.date), moneyAccountId: null, fieldRepId: fc.entryRepId, collectedByRepId: fc.entryRepId,
        amount: fc.amount.toString(), reference: fc.reference, note: fc.note ?? `Field collection ${fc.entryNo}`, preferSaleIds: fc.saleIds,
      }, meta);
      await tx.fieldCollection.update({ where: { id }, data: { status: "POSTED", postedById: actor.user.id, postedAt: new Date(), paymentId: receipt.id } });
      await audit(tx, { userId: actor.user.id, action: "POST", entity: FIELD_COLLECTION_ENTITY, entityId: id, after: { entryNo: fc.entryNo, receiptNo: receipt.receiptNo, repId: fc.entryRepId, amount: fc.amount.toString(), allocated: receipt.allocated, credit: receipt.credit }, ...meta });
      return { id, status: "POSTED" as const, receiptId: receipt.id, receiptNo: receipt.receiptNo, allocated: receipt.allocated, credit: receipt.credit };
    });
  } catch (e) {
    // D1: a blocked posting attempt is audited (in its own transaction, as the posting rolled back).
    if (blocked) await audit(prisma, { userId: actor.user.id, action: "POST_BLOCKED", entity: FIELD_COLLECTION_ENTITY, entityId: id, after: blocked, ...meta }).catch(() => undefined);
    throw e;
  }
}

// ───────────────────────────── Cancellation (E2) ─────────────────────────────

export async function cancelFieldCollection(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(cancelSchema, raw);
  const scope = scopeOf(actor);
  return withTx(async (tx) => {
    const fc = await lockEntry(tx, id);
    const own = fc.createdById === actor.user.id;
    if (scope && !own && fc.entryRepId !== scope.repId) throw notFound("Field collection");
    if (fc.status !== "PENDING") throw rule(fc.status === "POSTED" ? "A posted field collection cannot be cancelled; it can only be reversed" : `This field collection is already ${fc.status.toLowerCase()}`);
    // E2: the creator, or any sr:POST user (a self-service account only its own entries).
    if (!own && (scope || !can(actor, "sr", "POST"))) throw forbidden("Only the user who entered this field collection, or a user with the SR post permission, can cancel it");
    await tx.fieldCollection.update({ where: { id }, data: { status: "CANCELLED", cancelledById: actor.user.id, cancelledAt: new Date(), cancelReason: v.reason } });
    await audit(tx, { userId: actor.user.id, action: "CANCEL", entity: FIELD_COLLECTION_ENTITY, entityId: id, before: { status: "PENDING" }, after: { status: "CANCELLED", entryNo: fc.entryNo, reason: v.reason }, ...meta });
    return { id, status: "CANCELLED" as const };
  });
}

// ───────────────────────────── Reversal (E1, F1) ─────────────────────────────

export type SrReverseResult =
  | { status: "REVERSED"; id: string; date: string }
  | { status: "PENDING_APPROVAL"; id: string; approvalId: string; threshold: string };

function assertBothApprovals(actor: AuthContext, what: string) {
  if (!can(actor, "sr", "APPROVE") || !can(actor, "accounting", "APPROVE")) {
    throw forbidden(`Reversing ${what} needs both the SR approve and the accounting approve permission`);
  }
}

export async function reverseFieldCollection(actor: AuthContext, id: string, raw: unknown, meta: Meta): Promise<SrReverseResult> {
  const v = parseInput(srReverseSchema, raw);
  return auditRefusal(actor, { action: "REVERSE_REFUSED", entity: FIELD_COLLECTION_ENTITY, entityId: id, details: { reason: v.reason } }, meta, async () => {
    assertBothApprovals(actor, "a field collection");
    const fc = await prisma.fieldCollection.findUnique({ where: { id } });
    if (!fc) throw notFound("Field collection");
    if (fc.status !== "POSTED") throw rule(fc.status === "REVERSED" ? `${fc.entryNo} is already reversed` : "Only a posted field collection can be reversed");
    const pending = await prisma.approvalRequest.findFirst({ where: { type: "FIELD_COLLECTION_REVERSAL", entity: FIELD_COLLECTION_ENTITY, entityId: id, status: "PENDING" } });
    if (pending) throw rule(`A reversal of ${fc.entryNo} is already waiting for approval`);
    const threshold = await approvalThreshold(prisma);
    const amount = dec(fc.amount.toString());
    if (amount.gt(threshold)) {
      // F1 adds no restriction on who may ask; another entitled user decides (requester ≠ approver).
      const r = await requestApproval(actor, {
        type: "FIELD_COLLECTION_REVERSAL", entity: FIELD_COLLECTION_ENTITY, entityId: id,
        reason: `Reverse field collection ${fc.entryNo} (${formatBDT(moneyStr(amount))}): ${v.reason}`,
        payload: { reason: v.reason, amount: moneyStr(amount), docNo: fc.entryNo },
      }, meta);
      return { status: "PENDING_APPROVAL" as const, id, approvalId: r.id, threshold: moneyStr(threshold) };
    }
    if (fc.postedById === actor.user.id) throw forbidden("You posted this field collection, so another entitled user must reverse it (decision F1)");
    return withTx(async (tx) => ({ status: "REVERSED" as const, id, ...(await applyFieldCollectionReversal(tx, actor, id, { reason: v.reason, approvalRequestId: null }, meta)) }));
  });
}

export async function applyFieldCollectionReversal(tx: Tx, actor: AuthContext, id: string, opts: { reason: string; approvalRequestId: string | null }, meta: Meta) {
  const fc = await lockEntry(tx, id);
  if (fc.status !== "POSTED" || !fc.paymentId) throw rule("Only a posted field collection can be reversed");
  const threshold = await approvalThreshold(tx);
  if (dec(fc.amount.toString()).gt(threshold) && !opts.approvalRequestId) {
    throw new AppError("BUSINESS_RULE", `Reversals above ${formatBDT(moneyStr(threshold))} need approval by another user`, { code: "APPROVAL_REQUIRED" });
  }
  await tx.$queryRaw`SELECT "id" FROM "sales_payments" WHERE "id" = ${fc.paymentId} FOR UPDATE`;
  const p = await tx.salesPayment.findUniqueOrThrow({ where: { id: fc.paymentId }, include: { allocations: true } });
  await assertNoRefundFromCollection(tx, p.id, p.allocations);
  // E1: never below zero — when the rep has handed the cash in, the deposit is reversed first.
  await lockRep(tx, fc.entryRepId);
  const held = await repBalance(tx, fc.entryRepId, "SR_RECEIVABLE");
  if (held.lt(dec(fc.amount.toString()))) {
    throw rule(`${repLabel(fc.entryRep)} holds only ${formatBDT(moneyStr(held))} of SR / DSR cash; reversing ${formatBDT(fc.amount.toString())} would make it negative. Reverse the deposit of this cash first.`, { code: "SR_RECEIVABLE_NEGATIVE" });
  }
  const date = await reversalDate(tx, dbDateToISO(p.date)); // Phase 4 D8
  const rev = await reverseJournal(tx, p.journalEntryId, { date, reason: `Field collection ${fc.entryNo} reversed: ${opts.reason}`, userId: actor.user.id, approvalRequestId: opts.approvalRequestId });
  await tx.salesPayment.update({ where: { id: p.id }, data: { status: "REVERSED" } });
  await refreshPaymentStatus(tx, p.allocations.map((a) => a.saleId));
  await tx.fieldCollection.update({
    where: { id },
    data: { status: "REVERSED", reversedById: actor.user.id, reversedAt: new Date(), reversalReason: opts.reason, reversalApprovalId: opts.approvalRequestId, reversalEntryId: rev.id },
  });
  await audit(tx, {
    userId: actor.user.id, action: "REVERSE", entity: FIELD_COLLECTION_ENTITY, entityId: id,
    after: { entryNo: fc.entryNo, receiptNo: p.receiptNo, date, reason: opts.reason, reversalEntryNo: rev.entryNo, path: opts.approvalRequestId ? "request" : "direct", approvalRequestId: opts.approvalRequestId, originalPosterId: fc.postedById, released: p.allocations.map((a) => ({ saleId: a.saleId, amount: a.amount.toString() })) },
    ...meta,
  });
  return { date };
}

/** Approvals inbox: decide a field-collection reversal request; on approval it posts in the same transaction. */
export async function decideFieldCollectionReversal(actor: AuthContext, approvalId: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  return withTx(async (tx) => {
    const updated = await decideApprovalIn(tx, actor, approvalId, decision, note ?? undefined, meta);
    if (decision === "APPROVED") {
      const payload = (updated.payload ?? {}) as { reason?: string };
      await applyFieldCollectionReversal(tx, actor, updated.entityId, { reason: payload.reason || updated.reason, approvalRequestId: updated.id }, meta);
    }
    return updated;
  });
}

// ───────────────────────────── Reading ─────────────────────────────

export type FieldCollectionListQuery = ListQuery & { status?: string; repId?: string; customerId?: string; from?: string; to?: string };

export async function listFieldCollections(q: FieldCollectionListQuery, actor: AuthContext) {
  const s = q.search?.trim();
  const where: Prisma.FieldCollectionWhereInput = {
    AND: [entryScope(scopeOf(actor), actor.user.id), {
      ...(q.status ? { status: q.status as never } : {}),
      ...(q.repId ? { entryRepId: q.repId } : {}),
      ...(q.customerId ? { customerId: q.customerId } : {}),
      ...(s ? { OR: [{ entryNo: { contains: s, mode: "insensitive" } }, { reference: { contains: s, mode: "insensitive" } }, { customer: { name: { contains: s, mode: "insensitive" } } }] } : {}),
      ...(q.from || q.to ? { date: { ...(q.from ? { gte: isoToDbDate(q.from) } : {}), ...(q.to ? { lte: isoToDbDate(q.to) } : {}) } } : {}),
    }],
  };
  const [rows, total] = await Promise.all([
    prisma.fieldCollection.findMany({
      where, include: { customer: { select: { name: true, code: true } }, entryRep: repSelect, payment: { select: { receiptNo: true } } },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
    }),
    prisma.fieldCollection.count({ where }),
  ]);
  const pendingTotal = await prisma.fieldCollection.aggregate({ where: { AND: [where, { status: "PENDING" }] }, _sum: { amount: true }, _count: true });
  return { rows, total, pending: { count: pendingTotal._count, amount: moneyStr(dec(pendingTotal._sum.amount?.toString() ?? "0")) } };
}

export async function getFieldCollection(id: string, actor: AuthContext) {
  const fc = await prisma.fieldCollection.findFirst({
    where: { AND: [{ id }, entryScope(scopeOf(actor), actor.user.id)] },
    include: {
      customer: { select: { id: true, name: true, code: true, mobile: true } }, entryRep: repSelect,
      payment: { select: { id: true, receiptNo: true, status: true, allocations: { include: { sale: { select: { id: true, invoiceNo: true } } } }, journalEntry: { select: { entryNo: true } } } },
      reversalEntry: { select: { entryNo: true } },
    },
  });
  if (!fc) throw notFound("Field collection");
  const ids = [fc.createdById, fc.postedById, fc.cancelledById, fc.reversedById].filter((x): x is string => !!x);
  const users = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  const name = (x: string | null) => (x ? users.get(x) ?? "" : null);
  const [threshold, pending, currentRep, sales] = await Promise.all([
    approvalThreshold(prisma),
    prisma.approvalRequest.findFirst({ where: { type: "FIELD_COLLECTION_REVERSAL", entity: FIELD_COLLECTION_ENTITY, entityId: id, status: "PENDING" }, select: { id: true } }),
    activeRepId(prisma, fc.customerId),
    fc.saleIds.length ? prisma.sale.findMany({ where: { id: { in: fc.saleIds } }, select: { id: true, invoiceNo: true } }) : Promise.resolve([]),
  ]);
  return {
    ...fc,
    createdByName: name(fc.createdById), postedByName: name(fc.postedById), cancelledByName: name(fc.cancelledById), reversedByName: name(fc.reversedById),
    repChanged: fc.status === "PENDING" && currentRep !== fc.entryRepId,
    reversal: { needsApproval: dec(fc.amount.toString()).gt(threshold), threshold: moneyStr(threshold), pendingApprovalId: pending?.id ?? null },
    preferredInvoices: fc.saleIds.map((sid) => sales.find((x) => x.id === sid)).filter((x): x is { id: string; invoiceNo: string } => !!x),
  };
}
