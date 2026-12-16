import "server-only";
import type { Tx } from "../../db";
import { AppError, notFound } from "../../errors";
import { D, dec, qtyStr, type Dec } from "@/lib/money";

/**
 * An invoice created from a sales order may invoice only what is still pending on that order, for the
 * same customer, while the order is confirmed (decision Q3: nothing is reserved; stock is checked at posting).
 */
export async function assertOrderLines(tx: Tx, orderId: string, customerId: string, items: { productId: string; qty: string }[], _saleId?: string) {
  const o = await tx.salesOrder.findUnique({ where: { id: orderId }, include: { items: { include: { product: { select: { name: true } } } } } });
  if (!o) throw notFound("Sales order");
  if (o.customerId !== customerId) throw new AppError("VALIDATION_ERROR", "The invoice's customer differs from the order's customer", { fieldErrors: { customerId: ["Not the order's customer"] } });
  if (o.status !== "CONFIRMED" && o.status !== "PARTIALLY_INVOICED") throw new AppError("BUSINESS_RULE", `Order ${o.orderNo} is ${o.status.toLowerCase().replace("_", " ")} and cannot be invoiced`);
  const pending = new Map<string, Dec>();
  for (const it of o.items) pending.set(it.productId, (pending.get(it.productId) ?? new D(0)).plus(dec(it.qty.toString()).minus(dec(it.invoicedQty.toString()))));
  const want = new Map<string, Dec>();
  for (const it of items) want.set(it.productId, (want.get(it.productId) ?? new D(0)).plus(dec(it.qty)));
  for (const [productId, q] of want) {
    const left = pending.get(productId);
    const name = o.items.find((i) => i.productId === productId)?.product.name;
    if (left === undefined) throw new AppError("VALIDATION_ERROR", `A product on the invoice is not on order ${o.orderNo}`);
    if (q.gt(left)) throw new AppError("VALIDATION_ERROR", `${name}: only ${qtyStr(left).replace(/\.?0+$/, "")} is still pending on order ${o.orderNo}`);
  }
}

/** Add (+1, invoice posted) or remove (−1, invoice reversed) invoiced quantities and update the order status. */
export async function applyOrderInvoicing(tx: Tx, orderId: string, items: { productId: string; qty: string }[], sign: 1 | -1) {
  await tx.$queryRaw`SELECT "id" FROM "sales_orders" WHERE "id" = ${orderId} FOR UPDATE`;
  const lines = await tx.salesOrderItem.findMany({ where: { orderId }, orderBy: { id: "asc" } });
  const state = lines.map((l) => ({ id: l.id, productId: l.productId, qty: dec(l.qty.toString()), inv: dec(l.invoicedQty.toString()) }));
  for (const it of items) {
    let left = dec(it.qty);
    const mine = state.filter((l) => l.productId === it.productId);
    for (const l of sign === 1 ? mine : [...mine].reverse()) {
      if (left.lte(0)) break;
      const room = sign === 1 ? l.qty.minus(l.inv) : l.inv;
      const take = D.min(room, left);
      l.inv = sign === 1 ? l.inv.plus(take) : l.inv.minus(take);
      left = left.minus(take);
    }
    if (left.gt(0)) throw new AppError("BUSINESS_RULE", "The invoiced quantity does not match the order");
  }
  for (const l of state) await tx.salesOrderItem.update({ where: { id: l.id }, data: { invoicedQty: qtyStr(l.inv) } });
  const any = state.some((l) => l.inv.gt(0));
  const all = state.every((l) => l.inv.gte(l.qty));
  // A cancelled order stays cancelled when one of its earlier invoices is reversed.
  const o = await tx.salesOrder.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
  if (o.status === "CANCELLED") return;
  await tx.salesOrder.update({ where: { id: orderId }, data: { status: all ? "INVOICED" : any ? "PARTIALLY_INVOICED" : "CONFIRMED" } });
}
