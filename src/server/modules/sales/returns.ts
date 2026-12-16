import "server-only";
import { randomUUID } from "node:crypto";
import { prisma, withTx, Prisma, type Db, type Tx } from "../../db";
import { AppError, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { postJournal, type JournalLineInput } from "../../posting/journal";
import { nextDocNumber } from "../../posting/numbering";
import { assertFundsAvailable } from "../../posting/funds";
import { applyStock, planStock } from "../../posting/stock";
import { assertNotBackdated, withBackdatingAudit } from "../../posting/backdating";
import { assertNotFuture } from "../purchases/service";
import { proportional } from "@/lib/purchase-calc";
import { D, costStr, dec, moneyStr, qtyStr, type Dec } from "@/lib/money";
import { dbDateToISO, isoToDbDate, todayISO } from "@/lib/dates";
import { postReturnSchema, salesReturnSchema } from "@/lib/validation/sales";
import { refreshPaymentStatus } from "./dues";
import { returnSettlement, type ReturnSettlementState } from "@/lib/sales-calc";

type Meta = { ip?: string | null; requestId?: string | null };
type ReturnInput = { date: string; saleId: string; restock: boolean; refundAccountId: string | null; reason: string | null; items: { saleItemId: string; qty: string }[] };

/**
 * Sales returns (decisions Q4, Q9; plan §1.6). Every return is against a posted invoice of the same
 * customer, and each line against an invoice line:
 *   credit = the line's net value (line total − its share of the invoice discount), shared by quantity;
 *   cost   = the line's cost of sale (COGS at the sale), shared by quantity.
 * The last units of a line take whatever remains, so a full return clears the line exactly.
 * Settlement (owner's rule, 16-12-2026; see returnSettlement): the credit first reduces what is still
 * outstanding on the invoice (Cr AR); only the rest may be refunded from the chosen money account, never
 * more than was collected on the invoice and not yet refunded; credit beyond what the invoice charged
 * (after a negative round-off) reverses that round-off. Without a refund account everything goes to AR.
 * Journal: Dr Sales Returns / Cr AR + Cr refund account + Cr Rounding; restocked: Dr Inventory / Cr COGS;
 * damaged: Dr Damaged Stock Write-off / Cr COGS (not put back into stock).
 * The Walk-in Customer is always refunded through a money account, never credited (decision Q9): it
 * always pays in full at the sale, so its whole credit is refundable.
 */

/** What the invoice already has against it: live collections and earlier posted returns. */
export async function settlementState(db: Db, s: { id: string; grandTotal: Prisma.Decimal | string }): Promise<ReturnSettlementState> {
  const [col] = await db.$queryRaw<{ collected: string }[]>`
    SELECT COALESCE(SUM(a."amount"), 0)::text AS collected FROM "sales_payment_allocations" a JOIN "sales_payments" p ON p."id" = a."paymentId"
    WHERE a."saleId" = ${s.id} AND p."status" = 'POSTED'`;
  const r = await db.salesReturn.aggregate({ where: { saleId: s.id, status: "POSTED" }, _sum: { total: true, refundAmount: true, roundOffAmount: true } });
  const refunded = dec((r._sum.refundAmount ?? 0).toString());
  const roundOff = dec((r._sum.roundOffAmount ?? 0).toString());
  const credited = dec((r._sum.total ?? 0).toString()).minus(refunded).minus(roundOff);
  return { grandTotal: s.grandTotal.toString(), collected: col.collected, refunded: refunded.toString(), credited: credited.toString(), roundOff: roundOff.toString() };
}

async function loadSale(db: Db, saleId: string) {
  const s = await db.sale.findUnique({ where: { id: saleId }, include: { customer: true, items: { orderBy: { id: "asc" }, include: { product: { select: { name: true, code: true, unit: { select: { shortName: true, allowDecimal: true } } } } } } } });
  if (!s) throw new AppError("VALIDATION_ERROR", "Invoice not found", { fieldErrors: { saleId: ["Invoice not found"] } });
  if (s.status !== "POSTED") throw rule("Goods can only be returned against a posted invoice (not a draft or a reversed invoice)", { code: "RETURN_NEEDS_POSTED_INVOICE" });
  return s;
}

/** Quantity and credit already returned per invoice line (posted returns only). */
async function returnedSoFar(db: Db, saleId: string) {
  const rows = await db.salesReturnItem.groupBy({ by: ["saleItemId"], where: { return: { saleId, status: "POSTED" } }, _sum: { qty: true, lineTotal: true } });
  return new Map(rows.map((r) => [r.saleItemId!, { qty: dec((r._sum.qty ?? 0).toString()), credit: dec((r._sum.lineTotal ?? 0).toString()) }]));
}

/** Cost of sale per invoice line, from the stock movements of the sale. */
async function saleLineCosts(db: Db, saleId: string) {
  const mv = await db.stockMovement.findMany({ where: { sourceType: "SALE", sourceId: saleId }, select: { sourceLineId: true, totalCost: true } });
  return new Map(mv.map((m) => [m.sourceLineId!, dec(m.totalCost.toString()).abs()]));
}

/** Validate against the invoice and earlier returns, and price each line. */
async function priceLines(db: Db, v: ReturnInput) {
  const s = await loadSale(db, v.saleId);
  if (v.date < dbDateToISO(s.date)) throw new AppError("VALIDATION_ERROR", "A return cannot be dated before its invoice", { fieldErrors: { date: ["Before the invoice date"] } });
  if (s.customer.isWalkIn && !v.refundAccountId) {
    throw new AppError("BUSINESS_RULE", "A Walk-in Customer return is always refunded through a money account (decision Q9)", { code: "WALKIN_REFUND_ONLY", fieldErrors: { refundAccountId: ["Choose the account the refund is paid from"] } });
  }
  if (!s.vatAmount.isZero()) throw rule("This invoice carries VAT. Returns of VAT invoices need a VAT credit note, which is not available yet.", { code: "RETURN_VAT_NOT_SUPPORTED" });
  if (v.refundAccountId) {
    const acc = await db.moneyAccount.findUnique({ where: { id: v.refundAccountId } });
    if (!acc || !acc.isActive) throw new AppError("VALIDATION_ERROR", "Select an active refund account", { fieldErrors: { refundAccountId: ["Select an active account"] } });
  }
  const done = await returnedSoFar(db, s.id);
  const costs = await saleLineCosts(db, s.id);
  const seen = new Set<string>();
  const lines = v.items.map((it, n) => {
    if (seen.has(it.saleItemId)) throw new AppError("VALIDATION_ERROR", `Line ${n + 1}: the same invoice line appears twice`);
    seen.add(it.saleItemId);
    const si = s.items.find((i) => i.id === it.saleItemId);
    if (!si) throw new AppError("VALIDATION_ERROR", `Line ${n + 1}: not a line of this invoice`);
    const sold = dec(si.qty.toString());
    const prev = done.get(si.id) ?? { qty: new D(0), credit: new D(0) };
    const q = dec(it.qty);
    if (q.lte(0)) throw new AppError("VALIDATION_ERROR", `Line ${n + 1}: quantity must be greater than zero`);
    if (q.gt(sold.minus(prev.qty))) throw rule(`${si.product.name}: only ${qtyStr(sold.minus(prev.qty))} can still be returned`, { code: "RETURN_EXCEEDS" });
    const net = dec(si.lineTotal.toString()).minus(dec(si.invoiceDiscountShare.toString()));
    const credit = proportional(net, sold, prev.qty, prev.credit, q);
    const cogs = costs.get(si.id) ?? new D(0);
    const prevCost = proportional(cogs, sold, 0, 0, prev.qty);
    const cost = proportional(cogs, sold, prev.qty, prevCost, q);
    return { si, qty: q, credit, cost };
  });
  return { s, lines };
}

export async function createSalesReturn(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(salesReturnSchema, raw);
  assertNotFuture(v.date);
  return withTx(async (tx) => {
    const { s, lines } = await priceLines(tx, v);
    const r = await tx.salesReturn.create({
      data: {
        returnNo: `DRAFT-${randomUUID()}`, date: isoToDbDate(v.date), saleId: s.id, customerId: s.customerId, warehouseId: s.warehouseId,
        total: moneyStr(lines.reduce((a, l) => a.plus(l.credit), new D(0))), refundAccountId: v.refundAccountId, restock: v.restock, reason: v.reason, createdById: actor.user.id,
        items: { create: lines.map((l) => ({ saleItemId: l.si.id, productId: l.si.productId, qty: l.qty.toString(), rate: moneyStr(l.credit.div(l.qty)), unitCost: l.si.unitCost.toString(), lineTotal: moneyStr(l.credit) })) },
      },
    });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "SalesReturn", entityId: r.id, after: { ...v, invoiceNo: s.invoiceNo, total: r.total.toString() }, ...meta });
    return r;
  });
}

async function lockReturn(tx: Tx, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "sales_returns" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw notFound("Sales return");
  return tx.salesReturn.findUniqueOrThrow({ where: { id }, include: { items: true } });
}

export async function deleteSalesReturn(actor: AuthContext, id: string, meta: Meta) {
  return withTx(async (tx) => {
    const r = await lockReturn(tx, id);
    if (r.status !== "DRAFT") throw rule("Posted returns are never deleted");
    await tx.salesReturn.delete({ where: { id } });
    await audit(tx, { userId: actor.user.id, action: "DELETE", entity: "SalesReturn", entityId: id, before: r, ...meta });
    return { id };
  });
}

/**
 * Post a draft return. Quantities and amounts are checked again against the invoice and all posted
 * returns, under a lock on the invoice. A refund obeys the overdraw policy. Back-dated restocking is
 * refused (Option A) and `useTodayDate` re-dates the draft to today.
 */
export async function postSalesReturn(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const opts = parseInput(postReturnSchema, raw ?? {});
  const draft = await prisma.salesReturn.findUnique({ where: { id } });
  if (!draft) throw notFound("Sales return");
  if (draft.status !== "DRAFT") throw rule(`This return is already ${draft.status.toLowerCase()}`);
  const draftDate = dbDateToISO(draft.date);
  const dateISO = opts.useTodayDate ? todayISO() : draftDate;
  assertNotFuture(dateISO);

  return withBackdatingAudit(actor, { entity: "SalesReturn", entityId: id }, meta, () => withTx(async (tx) => {
    const r = await lockReturn(tx, id);
    if (r.status !== "DRAFT") throw rule(`This return is already ${r.status.toLowerCase()}`);
    await tx.$queryRaw`SELECT "id" FROM "sales" WHERE "id" = ${r.saleId} FOR UPDATE`;
    if (r.restock) await assertNotBackdated(tx, { warehouseId: r.warehouseId, productIds: r.items.map((i) => i.productId), date: dateISO, label: "This sales return" });
    if (dateISO !== draftDate) await tx.salesReturn.update({ where: { id }, data: { date: isoToDbDate(dateISO) } });
    const v: ReturnInput = { saleId: r.saleId!, date: dateISO, restock: r.restock, refundAccountId: r.refundAccountId, reason: r.reason, items: r.items.map((i) => ({ saleItemId: i.saleItemId!, qty: i.qty.toString() })) };
    const { s, lines } = await priceLines(tx, v);
    const credit = lines.reduce((a, l) => a.plus(l.credit), new D(0));
    const cost = lines.reduce((a, l) => a.plus(l.cost), new D(0));
    // Outstanding first, then a money refund of at most what was collected (owner's rule, 16-12-2026).
    const split = returnSettlement(credit, await settlementState(tx, s), !!r.refundAccountId);
    if (s.customer.isWalkIn && !split.accountCredit.isZero()) {
      throw new AppError("BUSINESS_RULE", "A Walk-in Customer return must be refunded in full through a money account (decision Q9)", { code: "WALKIN_REFUND_ONLY" });
    }

    let refundCoa: string | null = null;
    if (r.refundAccountId && split.refund.gt(0)) {
      await assertFundsAvailable(tx, actor, {
        date: dateISO, outflows: [{ moneyAccountId: r.refundAccountId, amount: split.refund }],
        document: `Refund for a return against ${s.invoiceNo}`, entity: "SalesReturn", entityId: id, override: { reason: opts.overdrawReason }, meta,
      });
      refundCoa = (await tx.moneyAccount.findUniqueOrThrow({ where: { id: r.refundAccountId } })).coaId;
    }

    const returnNo = await nextDocNumber(tx, "SALES_RETURN", dateISO);
    const byLine = new Map(r.items.map((i) => [i.saleItemId, i]));
    const plan = r.restock
      ? await planStock(tx, {
          warehouseId: r.warehouseId, date: dateISO, type: "SALES_RETURN", sourceType: "SALES_RETURN", sourceId: id, userId: actor.user.id, label: "This sales return",
          lines: lines.map((l) => ({ productId: l.si.productId, qty: l.qty, value: l.cost, sourceLineId: byLine.get(l.si.id)!.id })),
        })
      : null;

    const jl: JournalLineInput[] = [];
    if (credit.gt(0)) {
      jl.push({ account: { key: "SALES_RETURNS" }, debit: credit, memo: `Return against ${s.invoiceNo}` });
      if (split.accountCredit.gt(0)) jl.push({ account: { key: "AR" }, credit: split.accountCredit, customerId: s.customerId, memo: `Credit for return against ${s.invoiceNo}` });
      if (split.refund.gt(0)) jl.push({ account: { id: refundCoa! }, credit: split.refund, memo: "Refund to customer" });
      if (split.roundOff.gt(0)) jl.push({ account: { key: "ROUNDING" }, credit: split.roundOff, memo: `Round-off of ${s.invoiceNo} reversed` });
    }
    if (cost.gt(0)) {
      jl.push(r.restock ? { account: { key: "INVENTORY" }, debit: cost, memo: `Stock back ${returnNo}` } : { account: { key: "STOCK_DAMAGE" }, debit: cost, memo: `Damaged on return ${returnNo}` });
      jl.push({ account: { key: "COGS" }, credit: cost, memo: `Cost of goods returned ${returnNo}` });
    }
    const je = jl.length >= 2
      ? await postJournal(tx, { date: dateISO, source: "SALES_RETURN", sourceId: id, narration: `Sales return ${returnNo} from ${s.customer.name} (${s.invoiceNo})${r.reason ? `: ${r.reason}` : ""}`, userId: actor.user.id, lines: jl })
      : null;
    if (plan) await applyStock(tx, plan, je?.id ?? null);

    for (const l of lines) {
      await tx.salesReturnItem.update({ where: { id: byLine.get(l.si.id)!.id }, data: { qty: l.qty.toString(), rate: moneyStr(l.credit.div(l.qty)), unitCost: l.si.unitCost.toString(), lineTotal: moneyStr(l.credit) } });
    }
    await tx.salesReturn.update({ where: { id }, data: { returnNo, status: "POSTED", total: moneyStr(credit), refundAmount: moneyStr(split.refund), roundOffAmount: moneyStr(split.roundOff), journalEntryId: je?.id ?? null } });
    await refreshPaymentStatus(tx, [s.id]);
    await audit(tx, {
      userId: actor.user.id, action: "POST", entity: "SalesReturn", entityId: id,
      after: {
        returnNo, invoiceNo: s.invoiceNo, saleId: s.id, date: dateISO, ...(dateISO !== draftDate ? { dateChangedFrom: draftDate } : {}),
        restock: r.restock, refundAccountId: r.refundAccountId, credit: moneyStr(credit), cost: moneyStr(cost), settlement: split.asStrings(),
        lines: lines.map((l) => ({ saleItemId: l.si.id, product: l.si.product.name, qty: qtyStr(l.qty), credit: moneyStr(l.credit), unitCost: costStr(l.si.unitCost.toString()) })),
      },
      ...meta,
    });
    return { id, status: "POSTED", returnNo };
  }));
}

export type ReturnListQuery = ListQuery & { status?: string; customerId?: string; saleId?: string; from?: string; to?: string };

export async function listSalesReturns(q: ReturnListQuery) {
  const s = q.search?.trim();
  const where: Prisma.SalesReturnWhereInput = {
    ...(q.status ? { status: q.status as never } : {}),
    ...(q.customerId ? { customerId: q.customerId } : {}),
    ...(q.saleId ? { saleId: q.saleId } : {}),
    ...(s ? { OR: [{ returnNo: { contains: s, mode: "insensitive" } }, { sale: { invoiceNo: { contains: s, mode: "insensitive" } } }, { customer: { name: { contains: s, mode: "insensitive" } } }] } : {}),
    ...(q.from || q.to ? { date: { ...(q.from ? { gte: isoToDbDate(q.from) } : {}), ...(q.to ? { lte: isoToDbDate(q.to) } : {}) } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.salesReturn.findMany({
      where, include: { customer: { select: { name: true } }, sale: { select: { id: true, invoiceNo: true } }, _count: { select: { items: true } } },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
    }),
    prisma.salesReturn.count({ where }),
  ]);
  return { rows, total };
}

export async function getSalesReturn(id: string) {
  const r = await prisma.salesReturn.findUnique({
    where: { id },
    include: {
      customer: true, sale: { select: { id: true, invoiceNo: true, date: true } }, warehouse: { select: { name: true } },
      items: { orderBy: { id: "asc" }, include: { product: { select: { code: true, name: true, unit: { select: { shortName: true, allowDecimal: true } } } } } },
      journalEntry: { select: { entryNo: true, status: true } },
    },
  });
  if (!r) throw notFound("Sales return");
  const [createdBy, refund] = await Promise.all([
    prisma.user.findUnique({ where: { id: r.createdById }, select: { fullName: true } }),
    r.refundAccountId ? prisma.moneyAccount.findUnique({ where: { id: r.refundAccountId }, select: { name: true } }) : null,
  ]);
  return { ...r, createdByName: createdBy?.fullName ?? "", refundAccountName: refund?.name ?? null };
}

/** Invoice lines with what can still be returned and the credit per unit (for the return screen). */
export async function returnableLines(saleId: string) {
  const s = await loadSale(prisma, saleId);
  const done = await returnedSoFar(prisma, s.id);
  return {
    sale: { id: s.id, invoiceNo: s.invoiceNo, date: dbDateToISO(s.date), customer: { id: s.customer.id, name: s.customer.name, isWalkIn: s.customer.isWalkIn }, hasVat: !s.vatAmount.isZero() },
    settlement: await settlementState(prisma, s),
    lines: s.items.map((i) => {
      const sold = dec(i.qty.toString());
      const prev = done.get(i.id) ?? { qty: new D(0), credit: new D(0) };
      const net: Dec = dec(i.lineTotal.toString()).minus(dec(i.invoiceDiscountShare.toString()));
      return { saleItemId: i.id, productId: i.productId, name: i.product.name, code: i.product.code, unit: i.product.unit.shortName, allowDecimal: i.product.unit.allowDecimal, sold: qtyStr(sold), returned: qtyStr(prev.qty), returnable: qtyStr(sold.minus(prev.qty)), netUnit: costStr(net.div(sold)) };
    }),
  };
}
