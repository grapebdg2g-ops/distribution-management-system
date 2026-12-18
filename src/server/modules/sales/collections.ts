import "server-only";
import { prisma, withTx, Prisma } from "../../db";
import { AppError, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { reverseJournal } from "../../posting/journal";
import { assertFundsAvailable } from "../../posting/funds";
import { activeRepId } from "../sr/assignments";
import { docScope, type RepScope } from "../sr/scope";
import { assertNotFuture } from "../purchases/service";
import { D, dec, money, moneyStr } from "@/lib/money";
import { dbDateToISO, isoToDbDate, todayISO } from "@/lib/dates";
import { allocateCreditSchema, collectionReverseSchema, collectionSchema } from "@/lib/validation/sales";
import { allocatePayment, createSalesPayment } from "./payments";
import { refreshPaymentStatus, saleDues } from "./dues";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * Record money received from a customer (plan §1.5): Dr money account / Cr AR, allocated to chosen
 * invoices first, then oldest first; any remainder stays as the customer's credit. The Walk-in Customer
 * has no collections (decision Q9). A collection that looks like one already recorded (same customer,
 * date, amount and reference) needs confirmation.
 */
export async function createCollection(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(collectionSchema, raw);
  assertNotFuture(v.date);
  const customer = await prisma.customer.findUnique({ where: { id: v.customerId } });
  if (!customer) throw new AppError("VALIDATION_ERROR", "Customer not found", { fieldErrors: { customerId: ["Customer not found"] } });
  if (customer.isWalkIn) throw rule("The Walk-in Customer pays in full at the sale, so it has no collections (decision Q9)", { code: "WALKIN_NO_COLLECTION" });
  if (customer.status !== "ACTIVE") throw new AppError("VALIDATION_ERROR", "This customer is inactive", { fieldErrors: { customerId: ["Customer is inactive"] } });
  if (v.onlyChosen && !v.saleIds.length) throw new AppError("VALIDATION_ERROR", "Choose the invoices to allocate to", { fieldErrors: { saleIds: ["Choose at least one invoice"] } });
  return withTx(async (tx) => {
    // Lock the customer first, so two identical requests cannot both pass the duplicate check, and so the
    // SR/DSR recorded below cannot change before the receipt is written.
    await tx.$queryRaw`SELECT "id" FROM "customers" WHERE "id" = ${v.customerId} FOR UPDATE`;
    // Phase 5 D3: the customer's current active SR/DSR (or none), for reports and traceability only. The journal
    // stays Dr money account / Cr AR; SR/DSR Receivable, commission and achievement are not touched.
    const collectedByRepId = await activeRepId(tx, v.customerId);
    if (!v.confirmDuplicate) {
      const dup = await tx.salesPayment.findFirst({
        where: { customerId: v.customerId, date: isoToDbDate(v.date), amount: moneyStr(money(dec(v.amount))), status: "POSTED", atSaleId: null, reference: v.reference ?? null },
        select: { receiptNo: true },
      });
      if (dup) throw rule(`A collection of ৳${moneyStr(money(dec(v.amount)))} from this customer on this date${v.reference ? " with this reference" : ""} is already recorded (${dup.receiptNo}). Confirm to record another one.`, { code: "DUPLICATE_COLLECTION", receiptNo: dup.receiptNo });
    }
    if (v.saleIds.length) {
      const open = new Set((await saleDues(tx, { saleIds: v.saleIds, onlyOpen: true })).map((d) => d.id));
      const bad = v.saleIds.filter((id) => !open.has(id));
      if (bad.length) throw new AppError("VALIDATION_ERROR", "A chosen invoice is not an open invoice of this customer", { fieldErrors: { saleIds: ["Not an open invoice"] } });
      const own = await tx.sale.count({ where: { id: { in: v.saleIds }, customerId: v.customerId } });
      if (own !== v.saleIds.length) throw new AppError("VALIDATION_ERROR", "A chosen invoice belongs to another customer", { fieldErrors: { saleIds: ["Another customer's invoice"] } });
    }
    return createSalesPayment(tx, actor, {
      customerId: v.customerId, date: v.date, moneyAccountId: v.moneyAccountId, amount: v.amount, collectedByRepId,
      reference: v.reference, note: v.note, preferSaleIds: v.saleIds, onlyPreferred: v.onlyChosen,
    }, meta);
  });
}

/** Unallocated part of each posted collection of a customer (its credit from overpayments). */
async function unallocated(db: Prisma.TransactionClient | typeof prisma, customerId: string) {
  return db.$queryRaw<{ id: string; receiptNo: string; amount: string; left: string }[]>`
    SELECT p."id", p."receiptNo", p."amount"::text,
           (p."amount" - COALESCE((SELECT SUM(a."amount") FROM "sales_payment_allocations" a WHERE a."paymentId" = p."id"), 0))::text AS "left"
    FROM "sales_payments" p
    WHERE p."customerId" = ${customerId} AND p."status" = 'POSTED'
      AND p."amount" > COALESCE((SELECT SUM(a."amount") FROM "sales_payment_allocations" a WHERE a."paymentId" = p."id"), 0)
    ORDER BY p."date", p."createdAt"`;
}

/**
 * Apply a customer's unallocated collections (credit from overpayment) to open invoices: chosen
 * first, then oldest first. Allocation only: no money moves and no journal is posted (plan §1.5).
 */
export async function allocateCustomerCredit(actor: AuthContext, customerId: string, raw: unknown, meta: Meta) {
  const v = parseInput(allocateCreditSchema, raw);
  return withTx(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "customers" WHERE "id" = ${customerId} FOR UPDATE`;
    const c = await tx.customer.findUnique({ where: { id: customerId } });
    if (!c) throw notFound("Customer");
    const credits = await unallocated(tx, customerId);
    if (!credits.length) throw rule("This customer has no unallocated collection to apply");
    const out: { receiptNo: string; saleId: string; amount: string }[] = [];
    for (const p of credits) {
      const done = await allocatePayment(tx, p.id, customerId, dec(p.left), v.saleIds, false, todayISO()); // G8: applied today
      out.push(...done.map((d) => ({ receiptNo: p.receiptNo, saleId: d.saleId, amount: moneyStr(d.amount) })));
    }
    if (!out.length) throw rule("This customer has no open invoice to apply the credit to");
    await audit(tx, { userId: actor.user.id, action: "ALLOCATE_CREDIT", entity: "Customer", entityId: customerId, after: { allocations: out }, ...meta });
    return { allocations: out };
  });
}

/**
 * A return refund paid out of this collection would be left uncovered (refunds never exceed what was collected on an
 * invoice: owner's rule, 16-12-2026). Shared by office and field collection reversals (Phase 5 E1).
 */
export async function assertNoRefundFromCollection(tx: Prisma.TransactionClient, id: string, allocations: { saleId: string }[]) {
  for (const a of allocations) {
    const [x] = await tx.$queryRaw<{ collected: string; refunded: string; invoiceNo: string }[]>`
      SELECT s."invoiceNo",
        (SELECT COALESCE(SUM(al."amount"), 0) FROM "sales_payment_allocations" al JOIN "sales_payments" q ON q."id" = al."paymentId"
          WHERE al."saleId" = s."id" AND q."status" = 'POSTED' AND q."id" <> ${id})::text AS collected,
        (SELECT COALESCE(SUM(r."refundAmount"), 0) FROM "sales_returns" r WHERE r."saleId" = s."id" AND r."status" = 'POSTED')::text AS refunded
      FROM "sales" s WHERE s."id" = ${a.saleId} FOR UPDATE OF s`;
    if (dec(x.refunded).gt(dec(x.collected))) {
      throw rule(`A return of invoice ${x.invoiceNo} was refunded in money from this collection (৳${moneyStr(dec(x.refunded))} refunded), so the collection cannot be reversed.`, { code: "COLLECTION_FUNDS_REFUND" });
    }
  }
}

/**
 * Reverse a collection with a reason (sales:APPROVE): the money goes back out of the account under
 * the overdraw policy, and its allocations no longer count, so the invoices are due again. A payment
 * taken at sale is reversed only with its invoice.
 */
export async function reverseCollection(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(collectionReverseSchema, raw);
  assertNotFuture(v.date);
  return withTx(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "sales_payments" WHERE "id" = ${id} FOR UPDATE`;
    if (!rows.length) throw notFound("Collection");
    const p = await tx.salesPayment.findUniqueOrThrow({ where: { id }, include: { allocations: true } });
    if (p.status !== "POSTED") throw rule("This collection is already reversed");
    if (p.atSaleId) throw rule("This is an invoice's payment at sale. It is refunded by reversing the invoice or by a sales return.");
    if (!p.moneyAccountId) throw rule("This receipt is a field collection. Reverse it from the field collection (SR & DSR → Field collections).", { code: "FIELD_COLLECTION" });
    if (v.date < dbDateToISO(p.date)) throw new AppError("VALIDATION_ERROR", "The reversal date cannot be before the collection date", { fieldErrors: { date: ["Before the collection date"] } });
    await assertNoRefundFromCollection(tx, id, p.allocations);
    await assertFundsAvailable(tx, actor, {
      date: v.date, outflows: [{ moneyAccountId: p.moneyAccountId, amount: dec(p.amount.toString()) }],
      document: `Reversal of collection ${p.receiptNo}`, entity: "SalesPayment", entityId: id, override: { reason: v.overdrawReason }, meta,
    });
    const rev = await reverseJournal(tx, p.journalEntryId, { date: v.date, reason: `Collection ${p.receiptNo} reversed: ${v.reason}`, userId: actor.user.id });
    await tx.salesPayment.update({ where: { id }, data: { status: "REVERSED" } });
    await refreshPaymentStatus(tx, p.allocations.map((a) => a.saleId));
    await audit(tx, {
      userId: actor.user.id, action: "REVERSE", entity: "SalesPayment", entityId: id,
      after: { receiptNo: p.receiptNo, reason: v.reason, date: v.date, reversalEntryId: rev.id, released: p.allocations.map((a) => ({ saleId: a.saleId, amount: a.amount.toString() })) }, ...meta,
    });
    return { id, status: "REVERSED" };
  });
}

export type CollectionListQuery = ListQuery & { customerId?: string; moneyAccountId?: string; collectedByRepId?: string; status?: string; from?: string; to?: string; atSale?: string };

export function collectionWhere(q: CollectionListQuery): Prisma.SalesPaymentWhereInput {
  const s = q.search?.trim();
  return {
    ...(q.atSale === "1" ? { atSaleId: { not: null } } : q.atSale === "0" ? { atSaleId: null } : {}),
    ...(q.customerId ? { customerId: q.customerId } : {}),
    ...(q.moneyAccountId ? { moneyAccountId: q.moneyAccountId } : {}),
    ...(q.collectedByRepId ? { collectedByRepId: q.collectedByRepId } : {}),
    ...(q.status === "POSTED" || q.status === "REVERSED" ? { status: q.status } : {}),
    ...(s ? { OR: [{ receiptNo: { contains: s, mode: "insensitive" } }, { reference: { contains: s, mode: "insensitive" } }, { customer: { name: { contains: s, mode: "insensitive" } } }, { customer: { mobile: { contains: s } } }] } : {}),
    ...(q.from || q.to ? { date: { ...(q.from ? { gte: isoToDbDate(q.from) } : {}), ...(q.to ? { lte: isoToDbDate(q.to) } : {}) } } : {}),
  };
}

export async function listCollections(q: CollectionListQuery, scope: RepScope = null) {
  const where: Prisma.SalesPaymentWhereInput = { AND: [collectionWhere(q), docScope(scope)] };
  const [rows, total] = await Promise.all([
    prisma.salesPayment.findMany({
      where,
      include: {
        customer: { select: { name: true, code: true } }, moneyAccount: { select: { name: true } },
        collectedByRep: { select: { code: true, employee: { select: { name: true } } } },
        allocations: { include: { sale: { select: { id: true, invoiceNo: true } } } },
        atSale: { select: { invoiceNo: true } },
      },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
    }),
    prisma.salesPayment.count({ where }),
  ]);
  return {
    rows: rows.map((r) => {
      const allocated = r.allocations.reduce((a, x) => a.plus(dec(x.amount.toString())), new D(0));
      return { ...r, allocated: moneyStr(allocated), unallocated: moneyStr(dec(r.amount.toString()).minus(allocated)) };
    }),
    total,
  };
}

export async function getCollection(id: string, scope: RepScope = null) {
  const p = await prisma.salesPayment.findFirst({
    where: { id, ...docScope(scope) },
    include: {
      customer: true, moneyAccount: { select: { name: true, kind: true } },
      collectedByRep: { select: { code: true, employee: { select: { name: true } } } },
      allocations: { include: { sale: { select: { id: true, invoiceNo: true, date: true, grandTotal: true } } } },
      atSale: { select: { id: true, invoiceNo: true } },
      journalEntry: { select: { entryNo: true, status: true } },
    },
  });
  if (!p) throw notFound("Collection");
  const createdBy = await prisma.user.findUnique({ where: { id: p.createdById }, select: { fullName: true } });
  const allocated = p.allocations.reduce((a, x) => a.plus(dec(x.amount.toString())), new D(0));
  return { ...p, createdByName: createdBy?.fullName ?? "", allocated: moneyStr(allocated), unallocated: moneyStr(dec(p.amount.toString()).minus(allocated)) };
}

/** Customer's unallocated collections and open invoices (for the collection and credit screens). */
export async function customerCollectionState(customerId: string) {
  const [credits, open] = await Promise.all([unallocated(prisma, customerId), saleDues(prisma, { customerId, onlyOpen: true })]);
  return { credits, credit: moneyStr(credits.reduce((a, c) => a.plus(dec(c.left)), new D(0))), open };
}
