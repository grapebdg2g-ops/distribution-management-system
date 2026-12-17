import "server-only";
import { randomUUID } from "node:crypto";
import { prisma, withTx, Prisma, type Tx } from "../../db";
import { AppError, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { nextDocNumber } from "../../posting/numbering";
import { getSettings } from "../settings/service";
import { assertRepUsable } from "../sr/service";
import { activeRepId } from "../sr/assignments";
import { assertCustomerInScope, docScope, scopeOf, type RepScope } from "../sr/scope";
import { assertNotFuture } from "../purchases/service";
import { calcSale } from "@/lib/sales-calc";
import { D, dec, money, moneyStr, qtyStr, type Dec } from "@/lib/money";
import { dbDateToISO, isoToDbDate } from "@/lib/dates";
import { orderCancelSchema, salesOrderSchema, type SalesOrderInput } from "@/lib/validation/sales";
import { canChangeRate, channelFor, rateChangeRefused, resolvePrices } from "./pricing";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * Sales orders (plan §1.3, decision Q3). DRAFT → CONFIRMED → PARTIALLY_INVOICED → INVOICED, or CANCELLED.
 * Orders never touch stock or the books and reserve nothing: stock is checked only when an invoice made
 * from the order is posted. Rates follow the price list; a different rate needs sales:APPROVE (Q1), as on invoices.
 * Permissions: orders CREATE/EDIT/DELETE drafts, POST confirms, APPROVE cancels a confirmed order.
 */

export const isDraftOrderNo = (no: string) => no.startsWith("DRAFT-");

async function buildOrder(tx: Tx, actor: AuthContext, v: SalesOrderInput, existing: { productId: string; rate: string; rateSetById: string | null }[] = []) {
  const customer = await tx.customer.findUnique({ where: { id: v.customerId } });
  if (!customer) throw new AppError("VALIDATION_ERROR", "Customer not found", { fieldErrors: { customerId: ["Customer not found"] } });
  if (customer.status !== "ACTIVE") throw new AppError("VALIDATION_ERROR", "This customer is inactive", { fieldErrors: { customerId: ["Customer is inactive"] } });
  const channel = channelFor(customer, v.channel);
  // P5-Q4: an order records the customer's assigned rep for information; it is never chosen by hand.
  const repId = await activeRepId(tx, v.customerId);
  const ids = [...new Set(v.items.map((i) => i.productId))];
  if (ids.length !== v.items.length) throw new AppError("VALIDATION_ERROR", "A product appears twice on the order");
  const products = await tx.product.findMany({ where: { id: { in: ids } }, include: { unit: true } });
  const settings = await getSettings(tx);
  const prices = await resolvePrices(tx, { customerId: v.customerId, channel, date: v.date, productIds: ids });
  const mayChange = await canChangeRate(tx, actor);
  const pool = [...existing];
  const rateChanges: { productId: string; name: string; listRate: string; rate: string }[] = [];
  const items = v.items.map((it, i) => {
    const p = products.find((x) => x.id === it.productId);
    if (!p) throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: product not found`);
    if (p.status !== "ACTIVE") throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: ${p.name} is inactive`);
    if (!p.unit.allowDecimal && !dec(it.qty).isInteger()) throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: ${p.name} is sold in whole ${p.unit.name.toLowerCase()}s`);
    const listRate = money(prices.get(p.id)!.price);
    const rate = it.rate === undefined || it.rate === null || it.rate === "" ? listRate : money(dec(it.rate));
    let rateSetById: string | null = null;
    if (!rate.equals(listRate)) {
      const k = pool.findIndex((e) => e.productId === p.id && e.rateSetById && dec(e.rate).equals(rate));
      if (k >= 0) { rateSetById = pool[k].rateSetById; pool.splice(k, 1); } else {
        if (!mayChange) throw rateChangeRefused(i + 1, p.name);
        rateSetById = actor.user.id;
        rateChanges.push({ productId: p.id, name: p.name, listRate: moneyStr(listRate), rate: moneyStr(rate) });
      }
    }
    return { productId: p.id, qty: qtyStr(dec(it.qty)), rate: moneyStr(rate), listRate: moneyStr(listRate), discount: moneyStr(dec(it.discount)), rateSetById };
  });
  const calc = calcSale(items.map((i) => ({ ...i, vatRate: "0" })), {
    invoiceDiscount: "0", deliveryCharge: "0", roundOff: "0", vatEnabled: false,
    maxItemDiscountPercent: settings["discount.maxItemDiscountPercent"], maxInvoiceDiscountPercent: settings["discount.maxInvoiceDiscountPercent"], roundOffLimit: settings["sales.roundOffLimit"],
  });
  if (calc.errors.length) throw new AppError("VALIDATION_ERROR", calc.errors[0], { errors: calc.errors });
  return { channel, items, total: moneyStr(calc.subtotal), rateChanges, repId };
}

async function lockOrder(tx: Tx, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "sales_orders" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw notFound("Sales order");
  return tx.salesOrder.findUniqueOrThrow({ where: { id }, include: { items: { orderBy: { id: "asc" } } } });
}

function orderData(b: Awaited<ReturnType<typeof buildOrder>>, v: SalesOrderInput) {
  return {
    date: isoToDbDate(v.date), customerId: v.customerId, channel: b.channel, salesRepId: b.repId,
    deliveryDate: v.deliveryDate ? isoToDbDate(v.deliveryDate) : null, note: v.note, total: b.total, items: { create: b.items },
  };
}

export async function createOrder(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(salesOrderSchema, raw);
  assertNotFuture(v.date);
  return withTx(async (tx) => {
    await assertCustomerInScope(tx, scopeOf(actor), v.customerId); // P5-Q5: a self-service rep orders only for own customers
    const b = await buildOrder(tx, actor, v);
    const o = await tx.salesOrder.create({ data: { orderNo: `DRAFT-${randomUUID()}`, createdById: actor.user.id, ...orderData(b, v) } });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "SalesOrder", entityId: o.id, after: { ...v, channel: b.channel, total: b.total }, ...meta });
    if (b.rateChanges.length) await audit(tx, { userId: actor.user.id, action: "RATE_CHANGE", entity: "SalesOrder", entityId: o.id, after: { changes: b.rateChanges }, ...meta });
    return { id: o.id };
  });
}

export async function updateOrder(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(salesOrderSchema, raw);
  assertNotFuture(v.date);
  return withTx(async (tx) => {
    const before = await lockOrder(tx, id);
    const scope = scopeOf(actor);
    if (scope && !(await tx.salesOrder.count({ where: { id, ...docScope(scope) } }))) throw notFound("Sales order");
    if (before.status !== "DRAFT") throw rule("Only draft orders can be edited");
    await assertCustomerInScope(tx, scope, v.customerId);
    const b = await buildOrder(tx, actor, v, before.items.map((i) => ({ productId: i.productId, rate: i.rate.toString(), rateSetById: i.rateSetById })));
    await tx.salesOrderItem.deleteMany({ where: { orderId: id } });
    await tx.salesOrder.update({ where: { id }, data: orderData(b, v) });
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "SalesOrder", entityId: id, before, after: { ...v, channel: b.channel, total: b.total }, ...meta });
    if (b.rateChanges.length) await audit(tx, { userId: actor.user.id, action: "RATE_CHANGE", entity: "SalesOrder", entityId: id, after: { changes: b.rateChanges }, ...meta });
    return { id };
  });
}

export async function deleteOrder(actor: AuthContext, id: string, meta: Meta) {
  return withTx(async (tx) => {
    const before = await lockOrder(tx, id);
    if (before.status !== "DRAFT") throw rule("Only draft orders can be deleted. Cancel a confirmed order instead.");
    await tx.salesOrder.delete({ where: { id } });
    await audit(tx, { userId: actor.user.id, action: "DELETE", entity: "SalesOrder", entityId: id, before, ...meta });
    return { id };
  });
}

/** Confirm (orders:POST): the order gets its number. Nothing is reserved (decision Q3). */
export async function confirmOrder(actor: AuthContext, id: string, meta: Meta) {
  return withTx(async (tx) => {
    const o = await lockOrder(tx, id);
    if (o.status !== "DRAFT") throw rule(`This order is already ${o.status.toLowerCase().replace("_", " ")}`);
    const customer = await tx.customer.findUniqueOrThrow({ where: { id: o.customerId } });
    if (customer.status !== "ACTIVE") throw rule("This customer is inactive");
    await assertRepUsable(tx, o.salesRepId, o.salesRepId);
    const orderNo = await nextDocNumber(tx, "SALES_ORDER", dbDateToISO(o.date));
    await tx.salesOrder.update({ where: { id }, data: { orderNo, status: "CONFIRMED" } });
    await audit(tx, { userId: actor.user.id, action: "CONFIRM", entity: "SalesOrder", entityId: id, after: { orderNo, total: o.total.toString() }, ...meta });
    return { id, orderNo, status: "CONFIRMED" };
  });
}

/** Cancel (orders:APPROVE) a confirmed or part-invoiced order. Posted invoices stay; draft invoices from it must go first. */
export async function cancelOrder(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(orderCancelSchema, raw);
  return withTx(async (tx) => {
    const o = await lockOrder(tx, id);
    if (o.status !== "CONFIRMED" && o.status !== "PARTIALLY_INVOICED") throw rule(`A ${o.status.toLowerCase().replace("_", " ")} order cannot be cancelled`);
    const drafts = await tx.sale.count({ where: { orderId: id, status: "DRAFT" } });
    if (drafts) throw rule(`${drafts} draft invoice(s) were made from this order. Delete or post them first.`, { code: "ORDER_HAS_DRAFT_INVOICES" });
    await tx.salesOrder.update({ where: { id }, data: { status: "CANCELLED" } });
    await audit(tx, { userId: actor.user.id, action: "CANCEL", entity: "SalesOrder", entityId: id, before: { status: o.status }, after: { status: "CANCELLED", reason: v.reason }, ...meta });
    return { id, status: "CANCELLED" };
  });
}

export type OrderListQuery = ListQuery & { status?: string; customerId?: string; from?: string; to?: string };

export async function listOrders(q: OrderListQuery, scope: RepScope = null) {
  const s = q.search?.trim();
  const where: Prisma.SalesOrderWhereInput = {
    AND: [docScope(scope)],
    ...(q.status ? { status: q.status as never } : {}),
    ...(q.customerId ? { customerId: q.customerId } : {}),
    ...(s ? { OR: [{ orderNo: { contains: s, mode: "insensitive" } }, { customer: { name: { contains: s, mode: "insensitive" } } }] } : {}),
    ...(q.from || q.to ? { date: { ...(q.from ? { gte: isoToDbDate(q.from) } : {}), ...(q.to ? { lte: isoToDbDate(q.to) } : {}) } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.salesOrder.findMany({
      where, include: { customer: { select: { name: true } }, salesRep: { select: { employee: { select: { name: true } } } }, _count: { select: { items: true } } },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
    }),
    prisma.salesOrder.count({ where }),
  ]);
  return { rows, total };
}

export async function getOrder(id: string, scope: RepScope = null) {
  const o = await prisma.salesOrder.findFirst({
    where: { id, ...docScope(scope) },
    include: {
      customer: true, salesRep: { select: { id: true, code: true, type: true, employee: { select: { name: true } } } },
      items: { orderBy: { id: "asc" }, include: { product: { select: { id: true, code: true, name: true, unit: { select: { shortName: true, allowDecimal: true } }, inventory: { select: { qtyOnHand: true } } } } } },
      sales: { select: { id: true, invoiceNo: true, date: true, status: true, grandTotal: true }, orderBy: { createdAt: "asc" } },
    },
  });
  if (!o) throw notFound("Sales order");
  const createdBy = await prisma.user.findUnique({ where: { id: o.createdById }, select: { fullName: true } });
  return { ...o, createdByName: createdBy?.fullName ?? "" };
}

const OPEN: ("CONFIRMED" | "PARTIALLY_INVOICED")[] = ["CONFIRMED", "PARTIALLY_INVOICED"];

/** Pending quantity (ordered − invoiced) over all open orders, per product (information only, Q3). */
export async function pendingByProduct(productIds?: string[]) {
  const rows = await prisma.salesOrderItem.findMany({
    where: { order: { status: { in: OPEN } }, ...(productIds ? { productId: { in: productIds } } : {}) },
    select: { productId: true, qty: true, invoicedQty: true },
  });
  const m = new Map<string, Dec>();
  for (const r of rows) m.set(r.productId, (m.get(r.productId) ?? new D(0)).plus(dec(r.qty.toString()).minus(dec(r.invoicedQty.toString()))));
  return m;
}

/** Open order lines with quantity still to invoice (the pending-quantity view). */
export async function listPendingLines(q: { search?: string; customerId?: string; productId?: string }) {
  const s = q.search?.trim();
  const lines = await prisma.salesOrderItem.findMany({
    where: {
      order: { status: { in: OPEN }, ...(q.customerId ? { customerId: q.customerId } : {}) },
      ...(q.productId ? { productId: q.productId } : {}),
      ...(s ? { OR: [{ order: { orderNo: { contains: s, mode: "insensitive" } } }, { order: { customer: { name: { contains: s, mode: "insensitive" } } } }, { product: { name: { contains: s, mode: "insensitive" } } }, { product: { code: { contains: s, mode: "insensitive" } } }] } : {}),
    },
    include: {
      order: { select: { id: true, orderNo: true, date: true, deliveryDate: true, customer: { select: { name: true } } } },
      product: { select: { id: true, code: true, name: true, unit: { select: { shortName: true, allowDecimal: true } }, inventory: { select: { qtyOnHand: true } } } },
    },
    orderBy: [{ order: { date: "asc" } }, { id: "asc" }],
    take: 500,
  });
  const out = lines.filter((l) => dec(l.qty.toString()).gt(dec(l.invoicedQty.toString())));
  const pending = await pendingByProduct([...new Set(out.map((l) => l.productId))]);
  return out.map((l) => ({
    id: l.id, order: { ...l.order, date: dbDateToISO(l.order.date), deliveryDate: l.order.deliveryDate ? dbDateToISO(l.order.deliveryDate) : null },
    product: { id: l.product.id, code: l.product.code, name: l.product.name, unit: l.product.unit.shortName, allowDecimal: l.product.unit.allowDecimal },
    ordered: qtyStr(l.qty.toString()), invoiced: qtyStr(l.invoicedQty.toString()), pending: qtyStr(dec(l.qty.toString()).minus(dec(l.invoicedQty.toString()))),
    stock: qtyStr(l.product.inventory.reduce((a, i) => a.plus(dec(i.qtyOnHand.toString())), new D(0))),
    pendingAllOrders: qtyStr(pending.get(l.productId) ?? 0),
  }));
}

/** Lines still to invoice on an order, with the quantity, rate and a pro-rata discount (to pre-fill an invoice). */
export async function orderInvoiceLines(id: string) {
  const o = await getOrder(id);
  if (!OPEN.includes(o.status as never)) throw rule(`Order ${o.orderNo} is ${o.status.toLowerCase().replace("_", " ")} and cannot be invoiced`);
  return {
    order: o,
    lines: o.items.filter((i) => dec(i.qty.toString()).gt(dec(i.invoicedQty.toString()))).map((i) => {
      const qty = dec(i.qty.toString()), left = qty.minus(dec(i.invoicedQty.toString()));
      return {
        productId: i.productId, code: i.product.code, name: i.product.name, unit: i.product.unit.shortName, allowDecimal: i.product.unit.allowDecimal,
        stock: qtyStr(i.product.inventory.reduce((a, x) => a.plus(dec(x.qtyOnHand.toString())), new D(0))),
        qty: qtyStr(left), rate: moneyStr(i.rate.toString()), listRate: moneyStr(i.listRate.toString()), rateSetById: i.rateSetById,
        discount: moneyStr(money(dec(i.discount.toString()).mul(left).div(qty))),
      };
    }),
  };
}
