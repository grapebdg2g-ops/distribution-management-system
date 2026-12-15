import "server-only";
import { randomUUID } from "node:crypto";
import { prisma, withTx, Prisma, type Db, type Tx } from "../../db";
import { AppError, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { postJournal, reverseJournal, type JournalLineInput } from "../../posting/journal";
import { nextDocNumber } from "../../posting/numbering";
import { assertFundsAvailable } from "../../posting/funds";
import { applyStock, backdatedProducts, isLatestForProducts, planStock, planStockReversal } from "../../posting/stock";
import { getSettings } from "../settings/service";
import { approvedRequest, requestApproval } from "../approvals/service";
import { calcPurchase } from "@/lib/purchase-calc";
import { D, costStr, dec, money, moneyStr, type Dec } from "@/lib/money";
import { dbDateToISO, isoToDbDate, todayISO } from "@/lib/dates";
import { postPurchaseSchema, purchaseSchema, reverseSchema, supplierPaymentSchema, type PurchaseInput } from "@/lib/validation/purchases";

type Meta = { ip?: string | null; requestId?: string | null };

export const isDraftNo = (no: string) => no.startsWith("DRAFT-");
export const draftNo = () => `DRAFT-${randomUUID()}`;

export function assertNotFuture(dateISO: string) {
  if (dateISO > todayISO()) throw new AppError("VALIDATION_ERROR", "The date cannot be in the future", { fieldErrors: { date: ["Cannot be in the future"] } });
}

// ───────────────────────────── Dues & payment status ─────────────────────────────

/**
 * What is still owed on each posted purchase: grand total − payments allocated (not reversed)
 * − returns credited against the payable. Derived every time; never stored as an editable value.
 */
export async function purchaseDues(db: Db, where: { purchaseIds?: string[]; supplierId?: string }) {
  const rows = await db.$queryRaw<{ id: string; grandTotal: string; paid: string; returned: string; due: string }[]>`
    SELECT p."id", p."grandTotal"::text,
      COALESCE(pa.paid, 0)::text AS paid, COALESCE(pr.returned, 0)::text AS returned,
      (p."grandTotal" - COALESCE(pa.paid, 0) - COALESCE(pr.returned, 0))::text AS due
    FROM "purchases" p
    LEFT JOIN (SELECT a."purchaseId", SUM(a."amount") paid FROM "purchase_payment_allocations" a
               JOIN "purchase_payments" pp ON pp."id" = a."paymentId" AND pp."status" = 'POSTED' GROUP BY a."purchaseId") pa ON pa."purchaseId" = p."id"
    LEFT JOIN (SELECT r."purchaseId", SUM(r."total") returned FROM "purchase_returns" r
               WHERE r."status" = 'POSTED' AND r."refundAccountId" IS NULL GROUP BY r."purchaseId") pr ON pr."purchaseId" = p."id"
    WHERE p."status" = 'POSTED'
      AND (${where.supplierId ?? null}::text IS NULL OR p."supplierId" = ${where.supplierId ?? null})
      AND (${where.purchaseIds ?? null}::text[] IS NULL OR p."id" = ANY(${where.purchaseIds ?? null}::text[]))
    ORDER BY p."date", p."createdAt"`;
  return rows.map((r) => ({ ...r, dueDec: dec(r.due) }));
}

/** Recompute the (derived) payment status of purchases after payments or returns change. */
export async function refreshPaymentStatus(tx: Tx, purchaseIds: string[]) {
  if (!purchaseIds.length) return;
  for (const d of await purchaseDues(tx, { purchaseIds })) {
    const total = dec(d.grandTotal);
    const due = d.dueDec;
    const status = due.lte(0) ? "PAID" : due.lt(total) ? "PARTIAL" : "UNPAID";
    await tx.purchase.update({ where: { id: d.id }, data: { paymentStatus: status } });
  }
}

// ───────────────────────────── Queries ─────────────────────────────

const SORTS = { date: "date", grandTotal: "grandTotal", purchaseNo: "purchaseNo", createdAt: "createdAt" } as const;

export async function listPurchases(q: ListQuery & { supplierId?: string; status?: string; paymentStatus?: string; from?: string; to?: string }) {
  const where: Prisma.PurchaseWhereInput = {
    ...(q.search ? { OR: [
      { purchaseNo: { contains: q.search, mode: "insensitive" } }, { supplierInvoiceNo: { contains: q.search, mode: "insensitive" } },
      { supplier: { companyName: { contains: q.search, mode: "insensitive" } } },
    ] } : {}),
    ...(q.supplierId ? { supplierId: q.supplierId } : {}),
    ...(q.status && ["DRAFT", "POSTED", "REVERSED"].includes(q.status) ? { status: q.status as never } : {}),
    ...(q.paymentStatus && ["UNPAID", "PARTIAL", "PAID"].includes(q.paymentStatus) ? { paymentStatus: q.paymentStatus as never, status: "POSTED" } : {}),
    ...(q.from || q.to ? { date: { ...(q.from ? { gte: isoToDbDate(q.from) } : {}), ...(q.to ? { lte: isoToDbDate(q.to) } : {}) } } : {}),
  };
  const sort = SORTS[(q.sort ?? "date") as keyof typeof SORTS] ?? "date";
  const [rows, total] = await Promise.all([
    prisma.purchase.findMany({
      where, include: { supplier: { select: { companyName: true, code: true } }, _count: { select: { items: true } } },
      orderBy: [{ [sort]: q.dir }, { createdAt: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
    }),
    prisma.purchase.count({ where }),
  ]);
  const dues = new Map((await purchaseDues(prisma, { purchaseIds: rows.filter((r) => r.status === "POSTED").map((r) => r.id) })).map((d) => [d.id, d.due]));
  return { rows: rows.map((r) => ({ ...r, due: dues.get(r.id) ?? null })), total };
}

export async function getPurchase(id: string) {
  const p = await prisma.purchase.findUnique({
    where: { id },
    include: {
      supplier: true, warehouse: { select: { name: true } },
      items: { include: { product: { select: { id: true, code: true, name: true, unit: { select: { shortName: true, allowDecimal: true } } } }, returnItems: { where: { return: { status: "POSTED" } }, select: { qty: true } } }, orderBy: { id: "asc" } },
      costs: { include: { paidFromAccount: { select: { id: true, name: true } } }, orderBy: { id: "asc" } },
      returns: { orderBy: { createdAt: "asc" }, select: { id: true, returnNo: true, date: true, total: true, status: true, refundAccountId: true } },
      allocations: { include: { payment: { select: { id: true, paymentNo: true, date: true, status: true, moneyAccount: { select: { name: true } } } } } },
      journalEntry: { select: { id: true, entryNo: true, status: true } },
    },
  });
  if (!p) throw notFound("Purchase");
  const due = p.status === "POSTED" ? (await purchaseDues(prisma, { purchaseIds: [id] }))[0]?.due ?? "0" : null;
  const users = await prisma.user.findMany({ where: { id: { in: [p.createdById, p.postedById].filter(Boolean) as string[] } }, select: { id: true, fullName: true } });
  const name = (uid: string | null) => users.find((u) => u.id === uid)?.fullName ?? null;
  const approval = await prisma.approvalRequest.findFirst({ where: { entity: "Purchase", entityId: id }, orderBy: { createdAt: "desc" }, select: { id: true, status: true, type: true, decisionNote: true } });
  return {
    ...p, due, createdByName: name(p.createdById), postedByName: name(p.postedById), approval,
    items: p.items.map(({ returnItems, ...i }) => ({ ...i, returnedQty: returnItems.reduce((a, r) => a.plus(r.qty), new Prisma.Decimal(0)).toString() })),
  };
}

// ───────────────────────────── Drafts ─────────────────────────────

async function validateRefs(db: Db, v: PurchaseInput) {
  const supplier = await db.supplier.findUnique({ where: { id: v.supplierId } });
  if (!supplier) throw new AppError("VALIDATION_ERROR", "Supplier not found", { fieldErrors: { supplierId: ["Supplier not found"] } });
  if (supplier.status !== "ACTIVE") throw new AppError("VALIDATION_ERROR", "This supplier is inactive", { fieldErrors: { supplierId: ["Supplier is inactive"] } });
  const ids = [...new Set(v.items.map((i) => i.productId))];
  const products = await db.product.findMany({ where: { id: { in: ids } }, include: { unit: true } });
  for (const [i, it] of v.items.entries()) {
    const p = products.find((x) => x.id === it.productId);
    if (!p) throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: product not found`);
    if (p.status !== "ACTIVE") throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: ${p.name} is inactive`);
    if (!p.unit.allowDecimal && !dec(it.qty).isInteger()) throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: ${p.name} is counted in whole ${p.unit.name.toLowerCase()}s`);
  }
  const accIds = v.costs.map((c) => c.paidFromAccountId).filter(Boolean) as string[];
  if (accIds.length) {
    const accs = await db.moneyAccount.findMany({ where: { id: { in: accIds }, isActive: true } });
    if (accs.length !== new Set(accIds).size) throw new AppError("VALIDATION_ERROR", "An extra cost uses an unknown or inactive money account");
  }
  if (v.supplierInvoiceNo) {
    const dup = await db.purchase.findFirst({ where: { supplierId: v.supplierId, supplierInvoiceNo: v.supplierInvoiceNo, status: { not: "REVERSED" } } });
    if (dup) return dup; // caller decides (update of itself is fine)
  }
  return null;
}

async function itemRows(db: Db, v: PurchaseInput) {
  const basis = (await getSettings(db))["purchase.landedCostAllocation"];
  const calc = calcPurchase(v.items, v.discount, v.costs, basis);
  if (calc.errors.length) throw new AppError("VALIDATION_ERROR", calc.errors[0], { errors: calc.errors });
  return {
    calc,
    basis,
    items: v.items.map((it, i) => ({
      productId: it.productId, qty: it.qty, rate: it.rate, discount: it.discount,
      lineTotal: moneyStr(calc.lines[i].lineTotal), netValue: moneyStr(calc.lines[i].netValue),
      landedValue: moneyStr(calc.lines[i].landedValue), landedUnitCost: costStr(calc.lines[i].landedUnitCost),
    })),
    header: {
      subtotal: moneyStr(calc.subtotal), discount: moneyStr(calc.discount), additionalCost: moneyStr(calc.additionalCost),
      vatAmount: "0", grandTotal: moneyStr(calc.grandTotal),
    },
  };
}

function dupInvoiceError(no: string, existing: { purchaseNo: string }) {
  return new AppError("DUPLICATE", `Supplier invoice ${no} is already recorded (${isDraftNo(existing.purchaseNo) ? "a draft" : existing.purchaseNo})`, { fieldErrors: { supplierInvoiceNo: ["Already recorded for this supplier"] } });
}

export async function createPurchase(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(purchaseSchema, raw);
  assertNotFuture(v.date);
  return withTx(async (tx) => {
    const dup = await validateRefs(tx, v);
    if (dup && v.supplierInvoiceNo) throw dupInvoiceError(v.supplierInvoiceNo, dup);
    const { items, header } = await itemRows(tx, v);
    const wh = await tx.warehouse.findFirstOrThrow({ where: { isDefault: true } });
    const p = await tx.purchase.create({
      data: {
        purchaseNo: draftNo(), date: isoToDbDate(v.date), supplierId: v.supplierId, supplierInvoiceNo: v.supplierInvoiceNo, note: v.note,
        warehouseId: wh.id, createdById: actor.user.id, ...header,
        items: { create: items },
        costs: { create: v.costs.map((c) => ({ description: c.description, amount: c.amount, paidFromAccountId: c.paidFromAccountId, capitalize: true })) },
      },
    });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "Purchase", entityId: p.id, after: { ...v }, ...meta });
    return p;
  });
}

async function lockDraft(tx: Tx, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "purchases" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw notFound("Purchase");
  // Fixed line order: the paisa allocation of discounts and costs depends on it.
  const p = await tx.purchase.findUniqueOrThrow({ where: { id }, include: { items: { orderBy: { id: "asc" } }, costs: true } });
  return p;
}

export async function updatePurchase(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(purchaseSchema, raw);
  assertNotFuture(v.date);
  return withTx(async (tx) => {
    const before = await lockDraft(tx, id);
    if (before.status !== "DRAFT") throw rule("Only draft purchases can be edited. Posted purchases are corrected by a return or a reversal.");
    const dup = await validateRefs(tx, v);
    if (dup && dup.id !== id && v.supplierInvoiceNo) throw dupInvoiceError(v.supplierInvoiceNo, dup);
    const { items, header } = await itemRows(tx, v);
    await tx.purchaseItem.deleteMany({ where: { purchaseId: id } });
    await tx.purchaseCost.deleteMany({ where: { purchaseId: id } });
    const after = await tx.purchase.update({
      where: { id },
      data: {
        date: isoToDbDate(v.date), supplierId: v.supplierId, supplierInvoiceNo: v.supplierInvoiceNo, note: v.note, ...header,
        items: { create: items },
        costs: { create: v.costs.map((c) => ({ description: c.description, amount: c.amount, paidFromAccountId: c.paidFromAccountId, capitalize: true })) },
      },
    });
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "Purchase", entityId: id, before, after: { ...v }, ...meta });
    return after;
  });
}

export async function deletePurchase(actor: AuthContext, id: string, meta: Meta) {
  return withTx(async (tx) => {
    const before = await lockDraft(tx, id);
    if (before.status !== "DRAFT") throw rule("Posted purchases are never deleted. Use a purchase return or reverse the purchase.");
    await tx.approvalRequest.updateMany({ where: { entity: "Purchase", entityId: id, status: "PENDING" }, data: { status: "CANCELLED", decisionNote: "Draft deleted" } });
    await tx.purchase.delete({ where: { id } });
    await audit(tx, { userId: actor.user.id, action: "DELETE", entity: "Purchase", entityId: id, before, ...meta });
    return { id };
  });
}

// ───────────────────────────── Back-dating ─────────────────────────────

/**
 * Back-dated stock documents (dated before a product's latest movement) need an Admin's approval
 * for that exact date (decision 7). Returns null when the document may post, or the pending request.
 */
export async function backdatingGate(actor: AuthContext, args: { entity: string; entityId: string; warehouseId: string; productIds: string[]; date: string; label: string }, meta: Meta) {
  if (!(await getSettings())["stock.backdatedRequiresApproval"]) return null;
  const late = await backdatedProducts(prisma, args.warehouseId, args.productIds, args.date);
  if (!late.length) return null;
  const ok = await approvedRequest(prisma, "BACKDATED_STOCK", args.entity, args.entityId);
  if (ok && (ok.payload as { date?: string } | null)?.date === args.date) return null;
  const names = late.slice(0, 3).map((l) => `${l.name} (last movement ${l.latest})`).join(", ");
  return requestApproval(actor, {
    type: "BACKDATED_STOCK", entity: args.entity, entityId: args.entityId,
    reason: `${args.label} dated ${args.date} is earlier than the latest stock movement of ${names}${late.length > 3 ? ` and ${late.length - 3} more` : ""}`,
    payload: { date: args.date, products: late.map((l) => ({ id: l.id, name: l.name, latest: l.latest })) },
  }, meta);
}

/** Inside the posting transaction: the gate must still hold (another document may have posted meanwhile). */
export async function assertBackdatingAllowed(tx: Tx, args: { entity: string; entityId: string; warehouseId: string; productIds: string[]; date: string }) {
  if (!(await getSettings(tx))["stock.backdatedRequiresApproval"]) return;
  const late = await backdatedProducts(tx, args.warehouseId, args.productIds, args.date);
  if (!late.length) return;
  const ok = await approvedRequest(tx, "BACKDATED_STOCK", args.entity, args.entityId);
  if (!ok || (ok.payload as { date?: string } | null)?.date !== args.date) {
    throw rule("This entry is back-dated and needs an Admin's approval first. Post it again to send the request.");
  }
}

// ───────────────────────────── Posting ─────────────────────────────

export type PostResult = { id: string; status: "POSTED"; purchaseNo: string } | { id: string; status: "PENDING_APPROVAL"; approvalId: string; message: string };

export async function postPurchase(actor: AuthContext, id: string, raw: unknown, meta: Meta): Promise<PostResult> {
  const pay = parseInput(postPurchaseSchema, raw ?? {});
  const draft = await prisma.purchase.findUnique({ where: { id }, include: { items: true } });
  if (!draft) throw notFound("Purchase");
  if (draft.status !== "DRAFT") throw rule(`This purchase is already ${draft.status.toLowerCase()}`);
  const dateISO = dbDateToISO(draft.date);
  assertNotFuture(dateISO);

  const gate = await backdatingGate(actor, { entity: "Purchase", entityId: id, warehouseId: draft.warehouseId, productIds: draft.items.map((i) => i.productId), date: dateISO, label: "This purchase" }, meta);
  if (gate) {
    return { id, status: "PENDING_APPROVAL", approvalId: gate.id, message: gate.status === "PENDING" ? "This purchase is back-dated. An approval request was sent to the Admins; post it again once it is approved." : "Waiting for approval." };
  }

  return withTx(async (tx) => {
    const p = await lockDraft(tx, id);
    if (p.status !== "DRAFT") throw rule(`This purchase is already ${p.status.toLowerCase()}`);
    const supplier = await tx.supplier.findUniqueOrThrow({ where: { id: p.supplierId } });
    if (supplier.status !== "ACTIVE") throw rule("This supplier is inactive");
    await assertBackdatingAllowed(tx, { entity: "Purchase", entityId: id, warehouseId: p.warehouseId, productIds: p.items.map((i) => i.productId), date: dateISO });

    // Recompute from the stored lines so totals are exactly what gets posted.
    const v: PurchaseInput = {
      date: dateISO, supplierId: p.supplierId, supplierInvoiceNo: p.supplierInvoiceNo, note: p.note, discount: p.discount.toString(),
      items: p.items.map((i) => ({ productId: i.productId, qty: i.qty.toString(), rate: i.rate.toString(), discount: i.discount.toString() })),
      costs: p.costs.map((c) => ({ description: c.description, amount: c.amount.toString(), paidFromAccountId: c.paidFromAccountId })),
    };
    await validateRefs(tx, v);
    const { calc, header, basis } = await itemRows(tx, v);
    await assertFundsAvailable(tx, actor, {
      date: dateISO, document: `Purchase ${p.purchaseNo}`, entity: "Purchase", entityId: id, override: { reason: pay.overdrawReason }, meta,
      outflows: [
        ...p.costs.filter((c) => c.paidFromAccountId).map((c) => ({ moneyAccountId: c.paidFromAccountId!, amount: dec(c.amount.toString()) })),
        ...(pay.moneyAccountId ? [{ moneyAccountId: pay.moneyAccountId, amount: money(dec(pay.paidAmount)) }] : []),
      ],
    });
    for (const [i, it] of p.items.entries()) {
      const l = calc.lines[i];
      await tx.purchaseItem.update({ where: { id: it.id }, data: { lineTotal: moneyStr(l.lineTotal), netValue: moneyStr(l.netValue), landedValue: moneyStr(l.landedValue), landedUnitCost: costStr(l.landedUnitCost) } });
    }

    const purchaseNo = await nextDocNumber(tx, "PURCHASE", dateISO);
    const plan = await planStock(tx, {
      warehouseId: p.warehouseId, date: dateISO, type: "PURCHASE", sourceType: "PURCHASE", sourceId: id, userId: actor.user.id,
      lines: p.items.map((it, i) => ({ productId: it.productId, qty: it.qty.toString(), value: calc.lines[i].landedValue, sourceLineId: it.id })),
    });
    if (!plan.totalValue.equals(calc.inventoryValue)) throw new AppError("INTERNAL", "Stock value does not match the landed value");

    // Dr Inventory (landed value) / Cr AP (supplier payable) / Cr money accounts (costs paid directly)
    let je: { id: string } | null = null;
    if (calc.inventoryValue.gt(0)) {
      const lines: JournalLineInput[] = [{ account: { key: "INVENTORY" }, debit: calc.inventoryValue, memo: `Stock received ${purchaseNo}` }];
      if (calc.grandTotal.gt(0)) lines.push({ account: { key: "AP" }, credit: calc.grandTotal, supplierId: p.supplierId, memo: p.supplierInvoiceNo ? `Supplier invoice ${p.supplierInvoiceNo}` : null });
      const direct = new Map<string, Dec>();
      for (const c of p.costs) if (c.paidFromAccountId) direct.set(c.paidFromAccountId, (direct.get(c.paidFromAccountId) ?? new D(0)).plus(dec(c.amount.toString())));
      for (const [accId, amt] of direct) {
        const acc = await tx.moneyAccount.findUniqueOrThrow({ where: { id: accId } });
        lines.push({ account: { id: acc.coaId }, credit: amt, memo: "Purchase costs paid directly" });
      }
      je = await postJournal(tx, { date: dateISO, source: "PURCHASE", sourceId: id, narration: `Purchase ${purchaseNo} from ${supplier.companyName}`, userId: actor.user.id, lines });
    }
    await applyStock(tx, plan, je?.id ?? null);

    await tx.purchase.update({
      where: { id },
      // costAllocation freezes the basis used for these landed values; the setting may change later.
      data: { ...header, costAllocation: basis, purchaseNo, status: "POSTED", postedById: actor.user.id, postedAt: new Date(), journalEntryId: je?.id ?? null, paymentStatus: calc.grandTotal.gt(0) ? "UNPAID" : "PAID" },
    });

    // List purchase price follows the latest purchase rate (informational; stock cost is the WAC).
    // A back-dated purchase does not override a rate from a later-dated purchase.
    for (const it of p.items) {
      const later = await tx.purchaseItem.count({ where: { productId: it.productId, purchase: { status: "POSTED", date: { gt: p.date }, NOT: { id } } } });
      if (!later) await tx.product.update({ where: { id: it.productId }, data: { purchasePrice: it.rate } });
    }

    const paid = money(dec(pay.paidAmount));
    if (paid.gt(0)) {
      await createSupplierPayment(tx, actor, {
        supplierId: p.supplierId, date: dateISO, moneyAccountId: pay.moneyAccountId!, amount: moneyStr(paid),
        reference: pay.reference ?? null, note: `Paid with purchase ${purchaseNo}`, purchaseId: id,
      }, meta);
    }
    await audit(tx, { userId: actor.user.id, action: "POST", entity: "Purchase", entityId: id, after: { purchaseNo, costAllocation: basis, grandTotal: header.grandTotal, inventoryValue: moneyStr(calc.inventoryValue), paid: moneyStr(paid) }, ...meta });
    return { id, status: "POSTED" as const, purchaseNo };
  });
}

/**
 * Reverse a posted purchase exactly (journal + stock). Allowed only while nothing depends on it:
 * no returns, no payments allocated, and no later stock movement of its products.
 * Otherwise the correction is a purchase return.
 */
export async function reversePurchase(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(reverseSchema, raw);
  assertNotFuture(v.date);
  return withTx(async (tx) => {
    const p = await lockDraft(tx, id);
    if (p.status !== "POSTED") throw rule("Only a posted purchase can be reversed");
    if (v.date < dbDateToISO(p.date)) throw new AppError("VALIDATION_ERROR", "The reversal date cannot be before the purchase date");
    if (await tx.purchaseReturn.count({ where: { purchaseId: id, status: "POSTED" } })) throw rule("This purchase has returns. Record a further return instead of reversing it.");
    const paid = await tx.purchasePaymentAllocation.count({ where: { purchaseId: id, payment: { status: "POSTED" } } });
    if (paid) throw rule("Payments are allocated to this purchase. Reverse those payments first.");
    if (!(await isLatestForProducts(tx, "PURCHASE", id))) throw rule("Stock of these products has moved since this purchase. Record a purchase return instead.");

    const rev = p.journalEntryId ? await reverseJournal(tx, p.journalEntryId, { date: v.date, reason: `Purchase ${p.purchaseNo} reversed: ${v.reason}`, userId: actor.user.id }) : null;
    const plan = await planStockReversal(tx, { sourceType: "PURCHASE", sourceId: id, date: v.date, userId: actor.user.id, sourceTypeOfReversal: "PURCHASE_REVERSAL", type: "ADJUSTMENT_OUT" });
    const original = await tx.stockMovement.aggregate({ where: { sourceType: "PURCHASE", sourceId: id }, _sum: { totalCost: true } });
    if (!plan.totalValue.negated().equals(dec((original._sum.totalCost ?? 0).toString()))) throw new AppError("INTERNAL", "Reversal value does not match the original");
    await applyStock(tx, plan, rev?.id ?? null);
    await tx.purchase.update({ where: { id }, data: { status: "REVERSED" } });
    await audit(tx, { userId: actor.user.id, action: "REVERSE", entity: "Purchase", entityId: id, after: { reason: v.reason, date: v.date, reversalEntryId: rev?.id }, ...meta });
    return { id, status: "REVERSED" };
  });
}

// ───────────────────────────── Supplier payments ─────────────────────────────

type PaymentArgs = { supplierId: string; date: string; moneyAccountId: string; amount: string; reference?: string | null; note?: string | null; purchaseId?: string | null };

/**
 * Pay a supplier: Dr AP (supplier) / Cr money account. The amount is allocated to the chosen purchase
 * first, then to the oldest dues; anything left is an advance (negative payable).
 */
async function createSupplierPayment(tx: Tx, actor: AuthContext, a: PaymentArgs, meta: Meta) {
  const acc = await tx.moneyAccount.findUnique({ where: { id: a.moneyAccountId } });
  if (!acc || !acc.isActive) throw new AppError("VALIDATION_ERROR", "Select an active money account", { fieldErrors: { moneyAccountId: ["Select an active account"] } });
  const supplier = await tx.supplier.findUnique({ where: { id: a.supplierId } });
  if (!supplier) throw notFound("Supplier");
  const amount = money(dec(a.amount));
  // Serialize payments of one supplier so allocations never race.
  await tx.$queryRaw`SELECT "id" FROM "suppliers" WHERE "id" = ${a.supplierId} FOR UPDATE`;

  const paymentId = randomUUID();
  const paymentNo = await nextDocNumber(tx, "PURCHASE_PAYMENT", a.date);
  const je = await postJournal(tx, {
    date: a.date, source: "SUPPLIER_PAYMENT", sourceId: paymentId, userId: actor.user.id,
    narration: `Payment ${paymentNo} to ${supplier.companyName}${a.reference ? ` (ref ${a.reference})` : ""}`,
    lines: [
      { account: { key: "AP" }, debit: amount, supplierId: a.supplierId },
      { account: { id: acc.coaId }, credit: amount },
    ],
  });
  await tx.purchasePayment.create({
    data: { id: paymentId, paymentNo, date: isoToDbDate(a.date), supplierId: a.supplierId, moneyAccountId: acc.id, amount: moneyStr(amount), reference: a.reference ?? null, note: a.note ?? null, journalEntryId: je.id, createdById: actor.user.id },
  });

  let left = amount;
  const dues = (await purchaseDues(tx, { supplierId: a.supplierId })).filter((d) => d.dueDec.gt(0));
  const ordered = a.purchaseId ? [...dues.filter((d) => d.id === a.purchaseId), ...dues.filter((d) => d.id !== a.purchaseId)] : dues;
  const touched: string[] = [];
  for (const d of ordered) {
    if (left.lte(0)) break;
    const take = D.min(left, d.dueDec);
    await tx.purchasePaymentAllocation.create({ data: { paymentId, purchaseId: d.id, amount: moneyStr(take) } });
    touched.push(d.id);
    left = left.minus(take);
  }
  await refreshPaymentStatus(tx, touched);
  await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "PurchasePayment", entityId: paymentId, after: { paymentNo, ...a, advance: moneyStr(left) }, ...meta });
  return { id: paymentId, paymentNo, advance: moneyStr(left) };
}

export async function recordSupplierPayment(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(supplierPaymentSchema, raw);
  assertNotFuture(v.date);
  if (!v.confirmDuplicate) {
    // Same supplier and amount within 10 minutes (and same reference, if given) looks like a double entry.
    const recent = await prisma.purchasePayment.findFirst({
      where: { supplierId: v.supplierId, amount: v.amount, status: "POSTED", createdAt: { gte: new Date(Date.now() - 10 * 60 * 1000) }, ...(v.reference ? { reference: v.reference } : {}) },
    });
    if (recent) throw rule(`A payment of the same amount to this supplier was recorded a few minutes ago (${recent.paymentNo}). Confirm to record it again.`, { code: "POSSIBLE_DUPLICATE", paymentNo: recent.paymentNo });
  }
  return withTx(async (tx) => {
    await assertFundsAvailable(tx, actor, {
      date: v.date, outflows: [{ moneyAccountId: v.moneyAccountId, amount: money(dec(v.amount)) }],
      document: "Supplier payment", entity: "Supplier", entityId: v.supplierId, override: { reason: v.overdrawReason }, meta,
    });
    return createSupplierPayment(tx, actor, v, meta);
  });
}

export async function listSupplierPayments(q: ListQuery & { supplierId?: string; from?: string; to?: string }) {
  const where: Prisma.PurchasePaymentWhereInput = {
    ...(q.supplierId ? { supplierId: q.supplierId } : {}),
    ...(q.search ? { OR: [{ paymentNo: { contains: q.search, mode: "insensitive" } }, { reference: { contains: q.search, mode: "insensitive" } }, { supplier: { companyName: { contains: q.search, mode: "insensitive" } } }] } : {}),
    ...(q.from || q.to ? { date: { ...(q.from ? { gte: isoToDbDate(q.from) } : {}), ...(q.to ? { lte: isoToDbDate(q.to) } : {}) } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.purchasePayment.findMany({
      where, include: { supplier: { select: { companyName: true } }, moneyAccount: { select: { name: true } }, allocations: { include: { purchase: { select: { purchaseNo: true } } } } },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
    }),
    prisma.purchasePayment.count({ where }),
  ]);
  return { rows, total };
}

export async function reverseSupplierPayment(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(reverseSchema, raw);
  assertNotFuture(v.date);
  return withTx(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "purchase_payments" WHERE "id" = ${id} FOR UPDATE`;
    if (!rows.length) throw notFound("Payment");
    const pay = await tx.purchasePayment.findUniqueOrThrow({ where: { id }, include: { allocations: true } });
    if (pay.status !== "POSTED") throw rule("This payment is already reversed");
    await reverseJournal(tx, pay.journalEntryId, { date: v.date, reason: `Payment ${pay.paymentNo} reversed: ${v.reason}`, userId: actor.user.id });
    // Allocations stay as history; dues ignore allocations of reversed payments.
    await tx.purchasePayment.update({ where: { id }, data: { status: "REVERSED" } });
    await refreshPaymentStatus(tx, pay.allocations.map((a) => a.purchaseId));
    await audit(tx, { userId: actor.user.id, action: "REVERSE", entity: "PurchasePayment", entityId: id, after: { reason: v.reason }, ...meta });
    return { id, status: "REVERSED" };
  });
}

export async function moneyAccountOptions() {
  return prisma.moneyAccount.findMany({ where: { isActive: true }, select: { id: true, name: true, kind: true }, orderBy: { name: "asc" } });
}

