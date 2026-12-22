import "server-only";
import { randomUUID } from "node:crypto";
import { prisma, withTx, Prisma, type Db, type Tx } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import { can, type AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { postJournal, reverseJournal, type JournalLineInput } from "../../posting/journal";
import { lockSequence, nextDocNumber } from "../../posting/numbering";
import { customerBalance } from "../../posting/ledger";
import { assertFundsAvailable } from "../../posting/funds";
import { applyStock, isLatestForProducts, outCost, planStock, planStockReversal, stockState } from "../../posting/stock";
import { withBackdatingAudit } from "../../posting/backdating";
import { getSettings } from "../settings/service";
import { approvedRequest, decideApproval, requestApproval } from "../approvals/service";
import { activeRepId } from "../sr/assignments";
import { docScope, type RepScope } from "../sr/scope";
import { assertNotFuture } from "../purchases/service";
import { calcSale, isBelowCost, lossPerUnit } from "@/lib/sales-calc";
import { D, costStr, dec, money, moneyStr, qtyStr, type Dec } from "@/lib/money";
import { dbDateToISO, isoToDbDate, todayISO } from "@/lib/dates";
import { deliverySchema, postSaleSchema, saleApprovalRequestSchema, saleReverseSchema, saleSchema, type SaleInput } from "@/lib/validation/sales";
import { canChangeRate, channelFor, rateChangeRefused, resolvePrices, userHolds, type Channel } from "./pricing";
import { createSalesPayment } from "./payments";
import { refreshPaymentStatus, saleDues } from "./dues";
import { applyOrderInvoicing, assertOrderLines } from "./order-link";
import { notifyLowStock, stockCrossings } from "./low-stock";
import { pendingByProduct } from "./orders";

type Meta = { ip?: string | null; requestId?: string | null };

export const isDraftNo = (no: string) => no.startsWith("DRAFT-");
const draftNo = () => `DRAFT-${randomUUID()}`;

/** Refusals worth an audit entry even though the posting rolls back (plan §3: refused controlled actions). */
const AUDITED_REFUSALS = new Set(["BELOW_COST_APPROVAL_REQUIRED", "CREDIT_LIMIT_EXCEEDED", "RATE_CHANGE_NOT_ALLOWED", "WALKIN_FULL_PAYMENT", "APPROVER_CANNOT_POST"]);

async function withRefusalAudit<T>(actor: AuthContext, entityId: string, meta: Meta, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const code = e instanceof AppError ? (e.details as { code?: string } | undefined)?.code : undefined;
    if (code && AUDITED_REFUSALS.has(code)) {
      await audit(prisma, { userId: actor.user.id, action: "POST_REFUSED", entity: "Sale", entityId, after: { code, message: (e as AppError).message }, ...meta });
    }
    throw e;
  }
}

// ───────────────────────────── Draft building ─────────────────────────────

type ExistingLine = { productId: string; rate: string; rateSetById: string | null };

/**
 * Validate a draft and turn it into stored lines. Rates: the resolved price is stored as listRate;
 * a different rate needs sales:APPROVE (decision Q1) and records who set it. A changed rate that was set
 * earlier by an authorised user and is unchanged keeps its setter. Discounts need no extra permission
 * (decision Q8): they are caught by the below-cost rule at posting.
 */
async function buildDraft(tx: Tx, actor: AuthContext, v: SaleInput, existing: ExistingLine[] = []) {
  const customer = await tx.customer.findUnique({ where: { id: v.customerId } });
  if (!customer) throw new AppError("VALIDATION_ERROR", "Customer not found", { fieldErrors: { customerId: ["Customer not found"] } });
  if (customer.status !== "ACTIVE") throw new AppError("VALIDATION_ERROR", "This customer is inactive", { fieldErrors: { customerId: ["Customer is inactive"] } });
  const channel = channelFor(customer, v.channel);
  // B6: a draft shows the customer's assigned rep for information; posting stamps the rep assigned at that moment.
  const repId = await activeRepId(tx, v.customerId);
  if (v.orderId) await assertOrderLines(tx, v.orderId, v.customerId, v.items, undefined);

  const ids = [...new Set(v.items.map((i) => i.productId))];
  const products = await tx.product.findMany({ where: { id: { in: ids } }, include: { unit: true } });
  const settings = await getSettings(tx);
  const prices = await resolvePrices(tx, { customerId: v.customerId, channel, date: v.date, productIds: ids });
  const mayChange = await canChangeRate(tx, actor);
  const pool = [...existing];
  // An invoice made from an order may keep a rate that a user holding sales:APPROVE set on the order (Q1);
  // posting checks again that the setter still holds that permission.
  if (v.orderId) {
    const set = await tx.salesOrderItem.findMany({ where: { orderId: v.orderId, rateSetById: { not: null } }, select: { productId: true, rate: true, rateSetById: true } });
    pool.push(...set.map((l) => ({ productId: l.productId, rate: l.rate.toString(), rateSetById: l.rateSetById })));
  }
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
      if (k >= 0) {
        rateSetById = pool[k].rateSetById;
        pool.splice(k, 1);
      } else {
        if (!mayChange) throw rateChangeRefused(i + 1, p.name);
        rateSetById = actor.user.id;
        rateChanges.push({ productId: p.id, name: p.name, listRate: moneyStr(listRate), rate: moneyStr(rate) });
      }
    }
    return { productId: p.id, qty: it.qty, rate: moneyStr(rate), listRate: moneyStr(listRate), discount: it.discount, vatRate: (p.vatRate ?? 0).toString(), rateSetById };
  });

  const calc = calcSale(items, {
    invoiceDiscount: v.invoiceDiscount, deliveryCharge: v.deliveryCharge, roundOff: v.roundOff, vatEnabled: settings["vat.enabled"],
    maxItemDiscountPercent: settings["discount.maxItemDiscountPercent"], maxInvoiceDiscountPercent: settings["discount.maxInvoiceDiscountPercent"],
    roundOffLimit: settings["sales.roundOffLimit"],
  });
  if (calc.errors.length) throw new AppError("VALIDATION_ERROR", calc.errors[0], { errors: calc.errors });
  return {
    customer, channel, rateChanges, repId,
    items: items.map((it, i) => ({
      ...it, vatRate: settings["vat.enabled"] ? it.vatRate : "0",
      lineTotal: moneyStr(calc.lines[i].lineTotal), invoiceDiscountShare: moneyStr(calc.lines[i].share), vatAmount: moneyStr(calc.lines[i].vatAmount),
    })),
    header: {
      subtotal: moneyStr(calc.subtotal), invoiceDiscount: moneyStr(calc.invoiceDiscount), vatAmount: moneyStr(calc.vatAmount),
      deliveryCharge: moneyStr(calc.deliveryCharge), roundOff: moneyStr(calc.roundOff), grandTotal: moneyStr(calc.grandTotal),
    },
  };
}

async function lockSale(tx: Tx, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "sales" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw notFound("Invoice");
  return tx.sale.findUniqueOrThrow({ where: { id }, include: { items: { orderBy: { id: "asc" } } } });
}

async function pendingApprovals(db: Db, id: string) {
  return db.approvalRequest.findMany({ where: { entity: "Sale", entityId: id, status: "PENDING" } });
}

/** Editing a draft voids its earlier approvals: they were given for different figures (plan §1.7). */
async function voidApprovals(tx: Tx, actor: AuthContext, id: string, why: string, meta: Meta) {
  const approved = await tx.approvalRequest.findMany({ where: { entity: "Sale", entityId: id, status: "APPROVED" } });
  if (!approved.length) return;
  await tx.approvalRequest.updateMany({ where: { id: { in: approved.map((a) => a.id) } }, data: { status: "CANCELLED", decisionNote: `Voided: ${why}` } });
  await audit(tx, { userId: actor.user.id, action: "VOID_APPROVALS", entity: "Sale", entityId: id, after: { approvals: approved.map((a) => ({ id: a.id, type: a.type })), why }, ...meta });
}

function draftData(b: Awaited<ReturnType<typeof buildDraft>>, v: SaleInput) {
  return {
    date: isoToDbDate(v.date), channel: b.channel, customerId: v.customerId, salesRepId: b.repId, orderId: v.orderId, note: v.note, ...b.header,
    items: { create: b.items },
  };
}

export async function createSale(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(saleSchema, raw);
  assertNotFuture(v.date);
  return withTx(async (tx) => {
    const b = await buildDraft(tx, actor, v);
    const wh = await tx.warehouse.findFirstOrThrow({ where: { isDefault: true } });
    const s = await tx.sale.create({ data: { invoiceNo: draftNo(), warehouseId: wh.id, createdById: actor.user.id, ...draftData(b, v) } });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "Sale", entityId: s.id, after: { ...v, channel: b.channel, ...b.header }, ...meta });
    if (b.rateChanges.length) await audit(tx, { userId: actor.user.id, action: "RATE_CHANGE", entity: "Sale", entityId: s.id, after: { changes: b.rateChanges }, ...meta });
    return { id: s.id };
  });
}

export async function updateSale(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(saleSchema, raw);
  assertNotFuture(v.date);
  return withTx(async (tx) => {
    const before = await lockSale(tx, id);
    if (before.status !== "DRAFT") throw rule("Only draft invoices can be edited. Posted invoices are corrected by a return or a reversal.");
    if ((await pendingApprovals(tx, id)).length) throw rule("This draft is waiting for approval. Withdraw the request to edit it.");
    const b = await buildDraft(tx, actor, v, before.items.map((i) => ({ productId: i.productId, rate: i.rate.toString(), rateSetById: i.rateSetById })));
    await voidApprovals(tx, actor, id, "the draft was edited", meta);
    await tx.saleItem.deleteMany({ where: { saleId: id } });
    await tx.sale.update({ where: { id }, data: draftData(b, v) });
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "Sale", entityId: id, before: { ...before, items: before.items }, after: { ...v, channel: b.channel, ...b.header }, ...meta });
    if (b.rateChanges.length) await audit(tx, { userId: actor.user.id, action: "RATE_CHANGE", entity: "Sale", entityId: id, after: { changes: b.rateChanges }, ...meta });
    return { id };
  });
}

export async function deleteSale(actor: AuthContext, id: string, meta: Meta) {
  return withTx(async (tx) => {
    const before = await lockSale(tx, id);
    if (before.status !== "DRAFT") throw rule("Posted invoices are never deleted. Use a sales return or reverse the invoice.");
    await tx.approvalRequest.updateMany({ where: { entity: "Sale", entityId: id, status: { in: ["PENDING", "APPROVED"] } }, data: { status: "CANCELLED", decisionNote: "Draft deleted" } });
    await tx.sale.delete({ where: { id } });
    await audit(tx, { userId: actor.user.id, action: "DELETE", entity: "Sale", entityId: id, before, ...meta });
    return { id };
  });
}

// ───────────────────────────── Below-cost & credit checks ─────────────────────────────

type CostLine = { saleItemId: string; productId: string; name: string; qty: string; rate: string; discount: string; share: string; net: string; netUnit: string; wac: string; lossPerUnit: string };

/** Lines priced below cost, given each line's unit cost (current WAC for a draft, posting WAC at posting). */
function belowCostLines(items: { id: string; productId: string; qty: Prisma.Decimal | string; rate: Prisma.Decimal | string; discount: Prisma.Decimal | string; lineTotal: Prisma.Decimal | string; invoiceDiscountShare: Prisma.Decimal | string }[], unitCosts: Dec[], names: Map<string, string>): CostLine[] {
  const out: CostLine[] = [];
  items.forEach((it, i) => {
    const net = dec(it.lineTotal.toString()).minus(dec(it.invoiceDiscountShare.toString()));
    if (!isBelowCost(net, it.qty.toString(), unitCosts[i])) return;
    out.push({
      saleItemId: it.id, productId: it.productId, name: names.get(it.productId) ?? "", qty: qtyStr(it.qty.toString()), rate: moneyStr(it.rate.toString()),
      discount: moneyStr(it.discount.toString()), share: moneyStr(it.invoiceDiscountShare.toString()), net: moneyStr(net),
      netUnit: costStr(net.div(dec(it.qty.toString()))), wac: costStr(unitCosts[i]), lossPerUnit: costStr(lossPerUnit(net, it.qty.toString(), unitCosts[i])),
    });
  });
  return out;
}

async function currentCosts(db: Db, warehouseId: string, productIds: string[]) {
  return stockState(db, warehouseId, productIds);
}

/** Below-cost lines of a draft at today's WAC (shown on the draft and sent with an approval request). */
export async function draftBelowCost(db: Db, id: string) {
  const s = await db.sale.findUniqueOrThrow({ where: { id }, include: { items: { orderBy: { id: "asc" }, include: { product: { select: { name: true } } } } } });
  const costs = await currentCosts(db, s.warehouseId, s.items.map((i) => i.productId));
  // The unit cost posting would use now (qty × WAC rounded to paisa), so an approval matches posting exactly.
  const unitCosts = s.items.map((i) => {
    const st = costs.get(i.productId);
    const q = dec(i.qty.toString());
    return !st ? new D(0) : q.lte(st.qty) ? outCost(q, st).unitCost : st.avg;
  });
  return belowCostLines(s.items, unitCosts, new Map(s.items.map((i) => [i.productId, i.product.name])));
}

/** Credit exposure if the invoice were posted now with `paid` received at posting. */
async function creditExposure(db: Db, s: { customerId: string; grandTotal: Prisma.Decimal | string }, paid: Dec) {
  const c = await db.customer.findUniqueOrThrow({ where: { id: s.customerId } });
  const balance = await customerBalance(db, s.customerId);
  const exposure = balance.plus(dec(s.grandTotal.toString())).minus(paid);
  return { customer: c, balance, exposure, limit: dec(c.creditLimit.toString()), exceeded: dec(s.grandTotal.toString()).minus(paid).gt(0) && exposure.gt(dec(c.creditLimit.toString())) };
}

/**
 * Ask for a below-cost or credit-override approval for a draft (plan §1.7). The request carries the
 * figures the approver sees; the draft is locked until it is decided or withdrawn.
 */
export async function requestSaleApproval(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  if (!can(actor, "sales", "CREATE") && !can(actor, "sales", "POST")) throw forbidden();
  const v = parseInput(saleApprovalRequestSchema, raw);
  const s = await prisma.sale.findUnique({ where: { id }, include: { customer: true } });
  if (!s) throw notFound("Invoice");
  if (s.status !== "DRAFT") throw rule("Only a draft invoice needs approval");
  let payload: Prisma.InputJsonValue;
  if (v.type === "PRICE_BELOW_COST") {
    const lines = await draftBelowCost(prisma, id);
    if (!lines.length) throw rule("No line of this invoice is below cost at today's average cost");
    payload = { invoiceNo: s.invoiceNo, customer: s.customer.name, grandTotal: s.grandTotal.toString(), invoiceDiscount: s.invoiceDiscount.toString(), lines };
  } else {
    if (s.customer.isWalkIn) throw rule("The Walk-in Customer is cash-only: a credit override is not possible (decision Q6)");
    const paid = money(dec(v.paidAmount));
    const x = await creditExposure(prisma, s, paid);
    if (!x.exceeded) throw rule("This invoice is within the customer's credit limit");
    payload = { customer: s.customer.name, creditLimit: moneyStr(x.limit), balance: moneyStr(x.balance), grandTotal: s.grandTotal.toString(), paid: moneyStr(paid), exposure: moneyStr(x.exposure) };
  }
  return requestApproval(actor, { type: v.type, entity: "Sale", entityId: id, reason: v.reason, payload }, meta);
}

/** Withdraw pending requests so the draft can be edited again. */
export async function withdrawSaleApprovals(actor: AuthContext, id: string, meta: Meta) {
  return withTx(async (tx) => {
    const s = await lockSale(tx, id);
    if (s.status !== "DRAFT") throw rule("Only a draft's requests can be withdrawn");
    const pending = await pendingApprovals(tx, id);
    if (!pending.length) throw rule("Nothing is waiting for approval");
    await tx.approvalRequest.updateMany({ where: { id: { in: pending.map((p) => p.id) } }, data: { status: "CANCELLED", decisionNote: "Withdrawn" } });
    await audit(tx, { userId: actor.user.id, action: "WITHDRAW_APPROVAL", entity: "Sale", entityId: id, after: { approvals: pending.map((p) => ({ id: p.id, type: p.type })) }, ...meta });
    return { id };
  });
}

/**
 * Decide a below-cost or credit-override request. Besides the general rules (approvals:APPROVE, never
 * your own request), the approver needs sales:APPROVE and must not be the invoice's creator (plan §1.7).
 */
export async function decideSaleApproval(actor: AuthContext, approvalId: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  const r = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } });
  const s = await prisma.sale.findUnique({ where: { id: r.entityId } });
  if (!s) throw notFound("Invoice");
  if (s.status !== "DRAFT") throw rule("This invoice is no longer a draft");
  if (s.createdById === actor.user.id) throw forbidden("You created this invoice, so another user must decide its approval");
  if (!can(actor, "sales", "APPROVE")) throw forbidden("Deciding sales approvals needs the sales approve permission");
  return decideApproval(actor, approvalId, decision, note ?? undefined, meta);
}

// ───────────────────────────── Posting ─────────────────────────────

/**
 * Before posting, prices are resolved again for the posting date (plan §2.2). Lines that kept the list
 * price take the new price; authorised changed rates are kept. If anything changed, the draft is saved
 * (committed) with the new figures and the change is reported, so the user sees the new total first.
 */
async function refreshDraftPrices(actor: AuthContext, id: string, dateISO: string, meta: Meta) {
  return withTx(async (tx) => {
    const s = await lockSale(tx, id);
    if (s.status !== "DRAFT") return null;
    const prices = await resolvePrices(tx, { customerId: s.customerId, channel: s.channel as Channel, date: dateISO, productIds: s.items.map((i) => i.productId) });
    const changed = s.items
      .filter((i) => prices.has(i.productId) && !money(prices.get(i.productId)!.price).equals(dec(i.listRate.toString())))
      .map((i) => ({ productId: i.productId, from: moneyStr(i.listRate.toString()), to: moneyStr(prices.get(i.productId)!.price) }));
    if (!changed.length) return null;
    const v: SaleInput = {
      date: dateISO, customerId: s.customerId, channel: s.channel as Channel, salesRepId: undefined, orderId: s.orderId, note: s.note,
      invoiceDiscount: s.invoiceDiscount.toString(), deliveryCharge: s.deliveryCharge.toString(), roundOff: s.roundOff.toString(),
      items: s.items.map((i) => {
        const keep = i.rateSetById !== null && !dec(i.rate.toString()).equals(dec(i.listRate.toString()));
        return { productId: i.productId, qty: i.qty.toString(), rate: keep ? i.rate.toString() : null, discount: i.discount.toString() };
      }),
    };
    const b = await buildDraft(tx, actor, v, s.items.map((i) => ({ productId: i.productId, rate: i.rate.toString(), rateSetById: i.rateSetById })));
    await voidApprovals(tx, actor, id, "prices changed before posting", meta);
    await tx.saleItem.deleteMany({ where: { saleId: id } });
    await tx.sale.update({ where: { id }, data: { ...b.header, items: { create: b.items } } });
    await audit(tx, { userId: actor.user.id, action: "PRICES_UPDATED", entity: "Sale", entityId: id, before: { grandTotal: s.grandTotal.toString() }, after: { grandTotal: b.header.grandTotal, changed }, ...meta });
    return { from: moneyStr(s.grandTotal.toString()), to: b.header.grandTotal, changed };
  });
}

export type PostSaleResult = { id: string; status: "POSTED"; invoiceNo: string; receiptNo: string | null };

/**
 * Post a draft invoice in one transaction (plan §1.4): price, rate, below-cost and credit checks; stock
 * out at WAC (no negative stock, Option A back-dating); the journal; payment at sale; the order update.
 */
export async function postSale(actor: AuthContext, id: string, raw: unknown, meta: Meta): Promise<PostSaleResult> {
  const pay = parseInput(postSaleSchema, raw ?? {});
  const draft = await prisma.sale.findUnique({ where: { id } });
  if (!draft) throw notFound("Invoice");
  if (draft.status !== "DRAFT") throw rule(`This invoice is already ${draft.status.toLowerCase()}`);
  const draftDate = dbDateToISO(draft.date);
  const dateISO = pay.useTodayDate ? todayISO() : draftDate;
  assertNotFuture(dateISO);
  if ((await pendingApprovals(prisma, id)).length) throw rule("This invoice is waiting for approval");
  const refreshed = await refreshDraftPrices(actor, id, dateISO, meta);
  if (refreshed) {
    throw new AppError("BUSINESS_RULE", `Prices changed since this draft was saved. The invoice now uses the current prices (total ৳${refreshed.from} → ৳${refreshed.to}). Check it and post again.`, { code: "PRICES_UPDATED", ...refreshed });
  }

  const result = await withRefusalAudit(actor, id, meta, () => withBackdatingAudit(actor, { entity: "Sale", entityId: id }, meta, () => withTx(async (tx) => {
    const s = await lockSale(tx, id);
    if (s.status !== "DRAFT") throw rule(`This invoice is already ${s.status.toLowerCase()}`);
    if ((await pendingApprovals(tx, id)).length) throw rule("This invoice is waiting for approval");
    await tx.$queryRaw`SELECT "id" FROM "customers" WHERE "id" = ${s.customerId} FOR UPDATE`;
    const customer = await tx.customer.findUniqueOrThrow({ where: { id: s.customerId } });
    if (customer.status !== "ACTIVE") throw rule("This customer is inactive");
    // B6: the invoice takes the customer's assigned rep at posting (customer row locked above; the database checks it).
    const repId = await activeRepId(tx, s.customerId);
    if (dateISO !== dbDateToISO(s.date)) await tx.sale.update({ where: { id }, data: { date: isoToDbDate(dateISO) } });
    const settings = await getSettings(tx);
    const products = await tx.product.findMany({ where: { id: { in: s.items.map((i) => i.productId) } }, select: { id: true, name: true, status: true } });
    const names = new Map(products.map((p) => [p.id, p.name]));
    for (const p of products) if (p.status !== "ACTIVE") throw rule(`${p.name} is inactive`);

    // Q1: every changed rate was set by a user who holds sales:APPROVE now, and rate changes are allowed.
    for (const [i, it] of s.items.entries()) {
      if (dec(it.rate.toString()).equals(dec(it.listRate.toString()))) continue;
      if (!settings["pricing.allowPriceEdit"] || !it.rateSetById || !(await userHolds(tx, it.rateSetById, "sales", "APPROVE"))) {
        throw new AppError("BUSINESS_RULE", `Line ${i + 1} (${names.get(it.productId)}): the changed rate was not set by a user who may change rates`, { code: "RATE_CHANGE_NOT_ALLOWED" });
      }
    }
    // Recompute from the stored lines (settings may have changed since the draft was saved).
    const calc = calcSale(s.items.map((it) => ({ qty: it.qty.toString(), rate: it.rate.toString(), discount: it.discount.toString(), vatRate: it.vatRate.toString() })), {
      invoiceDiscount: s.invoiceDiscount.toString(), deliveryCharge: s.deliveryCharge.toString(), roundOff: s.roundOff.toString(), vatEnabled: settings["vat.enabled"],
      maxItemDiscountPercent: settings["discount.maxItemDiscountPercent"], maxInvoiceDiscountPercent: settings["discount.maxInvoiceDiscountPercent"],
      roundOffLimit: settings["sales.roundOffLimit"],
    });
    if (calc.errors.length) throw rule(calc.errors[0], { errors: calc.errors });
    const grand = calc.grandTotal;
    const paid = money(dec(pay.paidAmount));
    if (paid.gt(grand)) throw new AppError("VALIDATION_ERROR", "The amount paid cannot exceed the invoice total. Record any advance as a collection.", { fieldErrors: { paidAmount: ["More than the total"] } });
    if (customer.isWalkIn && !paid.equals(grand)) {
      throw new AppError("BUSINESS_RULE", `The Walk-in Customer pays in full at the sale: receive exactly ৳${moneyStr(grand)} (decisions Q6, Q9)`, { code: "WALKIN_FULL_PAYMENT", fieldErrors: { paidAmount: ["Must equal the invoice total"] } });
    }
    if (paid.gt(0)) {
      const acc = pay.moneyAccountId ? await tx.moneyAccount.findUnique({ where: { id: pay.moneyAccountId } }) : null;
      if (!acc || !acc.isActive) throw new AppError("VALIDATION_ERROR", "Select an active money account", { fieldErrors: { moneyAccountId: ["Select an active account"] } });
    }
    if (s.orderId) await assertOrderLines(tx, s.orderId, s.customerId, s.items.map((i) => ({ productId: i.productId, qty: i.qty.toString() })), id);

    // Stock out at WAC, under the inventory row locks (no negative stock, back-dating refused).
    const plan = await planStock(tx, {
      warehouseId: s.warehouseId, date: dateISO, type: "SALE", sourceType: "SALE", sourceId: id, userId: actor.user.id, label: "This invoice",
      lines: s.items.map((it) => ({ productId: it.productId, qty: dec(it.qty.toString()).negated(), sourceLineId: it.id })),
    });
    const unitCosts = plan.movements.map((m) => m.unitCost);
    const costTotal = plan.totalValue.negated();
    const items = s.items.map((it, i) => ({ ...it, lineTotal: moneyStr(calc.lines[i].lineTotal), invoiceDiscountShare: moneyStr(calc.lines[i].share), vatAmount: moneyStr(calc.lines[i].vatAmount) }));

    // Q1 / Q8: below cost needs an independent approval that still matches the figures.
    const below = belowCostLines(items, unitCosts, names);
    let belowCostApprovalId: string | null = null;
    if (below.length) {
      const a = await approvedRequest(tx, "PRICE_BELOW_COST", "Sale", id);
      if (a && a.decidedById === actor.user.id) throw new AppError("BUSINESS_RULE", "You approved this invoice's below-cost price, so another user must post it", { code: "APPROVER_CANNOT_POST" });
      const approved = new Map((((a?.payload as { lines?: CostLine[] } | null)?.lines) ?? []).map((l) => [l.saleItemId, l]));
      const ok = !!a && a.decidedById !== null && a.decidedById !== a.requestedById && a.decidedById !== s.createdById && below.every((l) => {
        const x = approved.get(l.saleItemId);
        return !!x && x.rate === l.rate && x.discount === l.discount && x.share === l.share && x.qty === l.qty && dec(l.lossPerUnit).lte(dec(x.lossPerUnit));
      });
      if (!ok) {
        throw new AppError("BUSINESS_RULE", `${below.length} line(s) are priced below cost (${below.map((l) => `${l.name}: net ৳${moneyStr(l.netUnit)} < cost ৳${moneyStr(l.wac)}`).join("; ")}). An independent PRICE_BELOW_COST approval is required.`, { code: "BELOW_COST_APPROVAL_REQUIRED", lines: below });
      }
      belowCostApprovalId = a!.id;
    }

    // Credit check (not for the Walk-in Customer, who always pays in full).
    let creditOverride = false;
    let creditApprovedById: string | null = null;
    if (!customer.isWalkIn) {
      const x = await creditExposure(tx, { customerId: s.customerId, grandTotal: moneyStr(grand) }, paid);
      if (x.exceeded) {
        const a = await approvedRequest(tx, "CREDIT_LIMIT_OVERRIDE", "Sale", id);
        if (a && a.decidedById === actor.user.id) throw new AppError("BUSINESS_RULE", "You approved this invoice's credit override, so another user must post it", { code: "APPROVER_CANNOT_POST" });
        const approvedExposure = dec(((a?.payload as { exposure?: string } | null)?.exposure) ?? "0");
        if (!a || !a.decidedById || a.decidedById === s.createdById || x.exposure.gt(approvedExposure)) {
          throw new AppError("BUSINESS_RULE", `Credit limit exceeded: balance ৳${moneyStr(x.balance)} + this invoice's due ৳${moneyStr(grand.minus(paid))} = ৳${moneyStr(x.exposure)}, limit ৳${moneyStr(x.limit)}. Collect more now or request a credit-limit override.`, {
            code: "CREDIT_LIMIT_EXCEEDED", balance: moneyStr(x.balance), exposure: moneyStr(x.exposure), limit: moneyStr(x.limit),
          });
        }
        creditOverride = true;
        creditApprovedById = a.decidedById;
      }
    }

    const invoiceNo = await nextDocNumber(tx, "SALE", dateISO);
    if (paid.gt(0)) await lockSequence(tx, "SALES_PAYMENT", dateISO); // before the journal entry (lock order)
    // Dr AR (grand total) + Sales Discount (invoice discount) [+ Rounding if negative]
    // Cr Sales (subtotal) + VAT Output + Delivery income [+ Rounding if positive]; Dr COGS / Cr Inventory
    const lines: JournalLineInput[] = [];
    if (grand.gt(0)) lines.push({ account: { key: "AR" }, debit: grand, customerId: s.customerId, memo: `Invoice ${invoiceNo}` });
    if (calc.invoiceDiscount.gt(0)) lines.push({ account: { key: "SALES_DISCOUNT" }, debit: calc.invoiceDiscount });
    if (calc.subtotal.gt(0)) lines.push({ account: { key: s.channel === "WHOLESALE" ? "SALES_WHOLESALE" : "SALES_RETAIL" }, credit: calc.subtotal });
    if (calc.vatAmount.gt(0)) lines.push({ account: { key: "VAT_OUTPUT" }, credit: calc.vatAmount });
    if (calc.deliveryCharge.gt(0)) lines.push({ account: { key: "DELIVERY_INCOME" }, credit: calc.deliveryCharge });
    if (calc.roundOff.gt(0)) lines.push({ account: { key: "ROUNDING" }, credit: calc.roundOff, memo: "Round-off" });
    if (calc.roundOff.lt(0)) lines.push({ account: { key: "ROUNDING" }, debit: calc.roundOff.abs(), memo: "Round-off" });
    if (costTotal.gt(0)) {
      lines.push({ account: { key: "COGS" }, debit: costTotal, memo: `Cost of ${invoiceNo}` });
      lines.push({ account: { key: "INVENTORY" }, credit: costTotal, memo: `Stock issued ${invoiceNo}` });
    }
    const je = lines.length ? await postJournal(tx, { date: dateISO, source: "SALE", sourceId: id, narration: `Invoice ${invoiceNo} to ${customer.name}`, userId: actor.user.id, lines }) : null;
    await applyStock(tx, plan, je?.id ?? null);

    for (const [i, it] of items.entries()) {
      await tx.saleItem.update({ where: { id: it.id }, data: { unitCost: costStr(unitCosts[i]), lineTotal: it.lineTotal, invoiceDiscountShare: it.invoiceDiscountShare, vatAmount: it.vatAmount, ...(settings["vat.enabled"] ? {} : { vatRate: "0" }) } });
    }
    await tx.sale.update({
      where: { id },
      data: {
        invoiceNo, status: "POSTED", postedById: actor.user.id, postedAt: new Date(), journalEntryId: je?.id ?? null, salesRepId: repId,
        subtotal: moneyStr(calc.subtotal), invoiceDiscount: moneyStr(calc.invoiceDiscount), vatAmount: moneyStr(calc.vatAmount), deliveryCharge: moneyStr(calc.deliveryCharge),
        roundOff: moneyStr(calc.roundOff), grandTotal: moneyStr(grand), costTotal: moneyStr(costTotal), paidAtSale: moneyStr(paid),
        paymentStatus: grand.lte(0) ? "PAID" : "UNPAID", belowCostApprovalId, creditOverride, creditApprovedById,
      },
    });
    let receiptNo: string | null = null;
    if (paid.gt(0)) {
      const p = await createSalesPayment(tx, actor, {
        customerId: s.customerId, date: dateISO, moneyAccountId: pay.moneyAccountId!, amount: moneyStr(paid), reference: pay.reference ?? null,
        collectedByRepId: repId, note: `Paid with invoice ${invoiceNo}`, atSaleId: id,
      }, meta);
      receiptNo = p.receiptNo;
    }
    await refreshPaymentStatus(tx, [id]);
    if (s.orderId) await applyOrderInvoicing(tx, s.orderId, s.items.map((i) => ({ productId: i.productId, qty: i.qty.toString() })), 1);
    await audit(tx, {
      userId: actor.user.id, action: "POST", entity: "Sale", entityId: id,
      after: {
        invoiceNo, date: dateISO, ...(dateISO !== draftDate ? { dateChangedFrom: draftDate } : {}), grandTotal: moneyStr(grand), costTotal: moneyStr(costTotal), paidAtSale: moneyStr(paid),
        receiptNo, belowCostApprovalId, creditOverride, creditApprovedById,
      },
      ...meta,
    });
    return { id, status: "POSTED" as const, invoiceNo, receiptNo, crossings: stockCrossings(plan) };
  })));
  await notifyLowStock(result.crossings, { entity: "Sale", id: result.id }).catch(() => undefined);
  return { id: result.id, status: result.status, invoiceNo: result.invoiceNo, receiptNo: result.receiptNo };
}

// ───────────────────────────── Reversal & delivery ─────────────────────────────

/**
 * Reverse a posted invoice exactly (journal + stock), with its own payment at sale refunded from the
 * account it came into (overdraw policy applies). Allowed only while nothing depends on it: no posted
 * return, no allocation from a later collection, and still the latest stock movement of its products.
 */
export async function reverseSale(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  if (!can(actor, "sales", "APPROVE")) throw forbidden("Reversing an invoice needs the sales approve permission");
  const v = parseInput(saleReverseSchema, raw);
  assertNotFuture(v.date);
  return withBackdatingAudit(actor, { entity: "Sale", entityId: id }, meta, () => withTx(async (tx) => {
    const s = await lockSale(tx, id);
    if (s.status !== "POSTED") throw rule("Only a posted invoice can be reversed");
    if (v.date < dbDateToISO(s.date)) throw new AppError("VALIDATION_ERROR", "The reversal date cannot be before the invoice date", { fieldErrors: { date: ["Before the invoice date"] } });
    if (await tx.salesReturn.count({ where: { saleId: id, status: "POSTED" } })) throw rule("This invoice has returns. Record a further return instead of reversing it.");
    const later = await tx.salesPaymentAllocation.count({ where: { saleId: id, payment: { status: "POSTED", OR: [{ atSaleId: null }, { atSaleId: { not: id } }] } } });
    if (later) throw rule("A later collection is allocated to this invoice. Reverse that collection first, or record a sales return.");
    if (!(await isLatestForProducts(tx, "SALE", id))) throw rule("Stock of these products has moved since this invoice. Record a sales return instead.");

    const atSale = await tx.salesPayment.findFirst({ where: { atSaleId: id, status: "POSTED" } });
    if (atSale) {
      if (!atSale.moneyAccountId) throw new AppError("INTERNAL", "A payment at sale has no money account");
      await assertFundsAvailable(tx, actor, {
        date: v.date, outflows: [{ moneyAccountId: atSale.moneyAccountId, amount: dec(atSale.amount.toString()) }],
        document: `Refund of invoice ${s.invoiceNo}`, entity: "Sale", entityId: id, override: { reason: v.overdrawReason }, meta,
      });
      await reverseJournal(tx, atSale.journalEntryId, { date: v.date, reason: `Payment ${atSale.receiptNo} refunded: invoice ${s.invoiceNo} reversed: ${v.reason}`, userId: actor.user.id });
      await tx.salesPayment.update({ where: { id: atSale.id }, data: { status: "REVERSED" } });
    }
    const rev = s.journalEntryId ? await reverseJournal(tx, s.journalEntryId, { date: v.date, reason: `Invoice ${s.invoiceNo} reversed: ${v.reason}`, userId: actor.user.id }) : null;
    const plan = await planStockReversal(tx, { sourceType: "SALE", sourceId: id, date: v.date, userId: actor.user.id, sourceTypeOfReversal: "SALE_REVERSAL" });
    if (!plan.totalValue.equals(dec(s.costTotal.toString()))) throw new AppError("INTERNAL", "Reversal value does not match the cost of the invoice");
    await applyStock(tx, plan, rev?.id ?? null);
    await tx.sale.update({ where: { id }, data: { status: "REVERSED" } });
    if (s.orderId) await applyOrderInvoicing(tx, s.orderId, s.items.map((i) => ({ productId: i.productId, qty: i.qty.toString() })), -1);
    await audit(tx, { userId: actor.user.id, action: "REVERSE", entity: "Sale", entityId: id, after: { invoiceNo: s.invoiceNo, reason: v.reason, date: v.date, reversalEntryId: rev?.id ?? null, refunded: atSale ? { receiptNo: atSale.receiptNo, amount: atSale.amount.toString() } : null }, ...meta });
    return { id, status: "REVERSED" };
  }));
}

const DELIVERY_ORDER = ["PENDING", "PACKED", "DISPATCHED", "DELIVERED"] as const;

/** Delivery status moves forward only (decision 1: operational; stock left at posting). Audited. */
export async function setDeliveryStatus(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(deliverySchema, raw);
  return withTx(async (tx) => {
    const s = await lockSale(tx, id);
    if (s.status !== "POSTED") throw rule("Only a posted invoice has a delivery status");
    if (DELIVERY_ORDER.indexOf(v.status) <= DELIVERY_ORDER.indexOf(s.deliveryStatus)) throw rule(`The invoice is already ${s.deliveryStatus.toLowerCase()}`);
    await tx.sale.update({ where: { id }, data: { deliveryStatus: v.status, ...(v.status === "DELIVERED" ? { deliveredAt: new Date(), deliveredById: actor.user.id } : {}) } });
    await audit(tx, { userId: actor.user.id, action: "DELIVERY_STATUS", entity: "Sale", entityId: id, before: { deliveryStatus: s.deliveryStatus }, after: { deliveryStatus: v.status }, ...meta });
    return { id, deliveryStatus: v.status };
  });
}

// ───────────────────────────── Queries ─────────────────────────────

export type SaleListQuery = ListQuery & { status?: string; channel?: string; customerId?: string; salesRepId?: string; paymentStatus?: string; deliveryStatus?: string; from?: string; to?: string };

export function saleWhere(q: SaleListQuery): Prisma.SaleWhereInput {
  return {
    ...(q.status && ["DRAFT", "POSTED", "REVERSED"].includes(q.status) ? { status: q.status as never } : {}),
    ...(q.channel === "WHOLESALE" || q.channel === "RETAIL" ? { channel: q.channel } : {}),
    ...(q.customerId ? { customerId: q.customerId } : {}),
    ...(q.salesRepId ? { salesRepId: q.salesRepId } : {}),
    ...(q.paymentStatus && ["UNPAID", "PARTIAL", "PAID"].includes(q.paymentStatus) ? { paymentStatus: q.paymentStatus as never, status: "POSTED" } : {}),
    ...(q.deliveryStatus && DELIVERY_ORDER.includes(q.deliveryStatus as never) ? { deliveryStatus: q.deliveryStatus as never, status: "POSTED" } : {}),
    ...(q.search ? { OR: [
      { invoiceNo: { contains: q.search, mode: "insensitive" } }, { customer: { name: { contains: q.search, mode: "insensitive" } } },
      { customer: { code: { contains: q.search, mode: "insensitive" } } }, { note: { contains: q.search, mode: "insensitive" } },
    ] } : {}),
    ...(q.from || q.to ? { date: { ...(q.from ? { gte: isoToDbDate(q.from) } : {}), ...(q.to ? { lte: isoToDbDate(q.to) } : {}) } } : {}),
  };
}

export async function listSales(q: SaleListQuery, scope: RepScope = null) {
  const where: Prisma.SaleWhereInput = { AND: [saleWhere(q), docScope(scope)] };
  const [rows, total] = await Promise.all([
    prisma.sale.findMany({
      where, include: { customer: { select: { name: true, code: true, isWalkIn: true } }, salesRep: { select: { employee: { select: { name: true } } } } },
      orderBy: [{ date: q.sort === "date" && q.dir === "asc" ? "asc" : "desc" }, { createdAt: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
    }),
    prisma.sale.count({ where }),
  ]);
  const dues = new Map((await saleDues(prisma, { saleIds: rows.filter((r) => r.status === "POSTED").map((r) => r.id) })).map((d) => [d.id, d.due]));
  return { rows: rows.map((r) => ({ ...r, due: dues.get(r.id) ?? null })), total };
}

export async function getSale(id: string, scope: RepScope = null) {
  const s = await prisma.sale.findFirst({
    where: { id, ...docScope(scope) },
    include: {
      customer: true, warehouse: { select: { name: true } },
      salesRep: { select: { code: true, type: true, employee: { select: { name: true, mobile: true } } } },
      order: { select: { id: true, orderNo: true } },
      items: { orderBy: { id: "asc" }, include: { product: { select: { code: true, name: true, unit: { select: { shortName: true, allowDecimal: true } } } } } },
      allocations: { include: { payment: { select: { id: true, receiptNo: true, date: true, status: true, atSaleId: true, moneyAccount: { select: { name: true } } } } } },
      returns: { select: { id: true, returnNo: true, date: true, total: true, status: true, refundAccountId: true, refundAmount: true, roundOffAmount: true } },
    },
  });
  if (!s) throw notFound("Invoice");
  const userIds = [s.createdById, s.postedById, s.deliveredById, s.creditApprovedById, ...s.items.map((i) => i.rateSetById)].filter((x): x is string => !!x);
  const users = new Map((await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  const approvals = await prisma.approvalRequest.findMany({ where: { entity: "Sale", entityId: id }, include: { requestedBy: { select: { fullName: true } }, decidedBy: { select: { fullName: true } } }, orderBy: { createdAt: "desc" } });
  const due = s.status === "POSTED" ? (await saleDues(prisma, { saleIds: [id] }))[0] ?? null : null;
  const belowCost = s.status === "DRAFT" ? await draftBelowCost(prisma, id) : [];
  const stock = s.status === "DRAFT" ? await currentCosts(prisma, s.warehouseId, s.items.map((i) => i.productId)) : new Map();
  const credit = s.status === "DRAFT" && !s.customer.isWalkIn ? await creditExposure(prisma, s, new D(0)) : null;
  const returned = await prisma.salesReturnItem.groupBy({ by: ["saleItemId"], where: { return: { saleId: id, status: "POSTED" } }, _sum: { qty: true } });
  return {
    ...s, due, belowCost, approvals,
    stockOnHand: Object.fromEntries([...stock.entries()].map(([k, v]) => [k, qtyStr((v as { qty: Dec }).qty)])),
    credit: credit ? { balance: moneyStr(credit.balance), limit: moneyStr(credit.limit), exposure: moneyStr(credit.exposure), exceeded: credit.exceeded } : null,
    returnedQty: Object.fromEntries(returned.map((r) => [r.saleItemId, (r._sum.qty ?? 0).toString()])),
    names: { createdBy: users.get(s.createdById) ?? "", postedBy: s.postedById ? users.get(s.postedById) ?? "" : "", deliveredBy: s.deliveredById ? users.get(s.deliveredById) ?? "" : "", creditApprovedBy: s.creditApprovedById ? users.get(s.creditApprovedById) ?? "" : "" },
    rateSetBy: Object.fromEntries(s.items.filter((i) => i.rateSetById).map((i) => [i.id, users.get(i.rateSetById!) ?? ""])),
  };
}

/** Products for the invoice screen with the customer's resolved price and stock on hand. */
export async function saleProductOptions(a: { search?: string; customerId?: string; channel?: string; date?: string; ids?: string[] }) {
  const s = a.search?.trim();
  const products = await prisma.product.findMany({
    where: { status: "ACTIVE", ...(a.ids?.length ? { id: { in: a.ids } } : {}), ...(s ? { OR: [{ name: { contains: s, mode: "insensitive" } }, { code: { contains: s, mode: "insensitive" } }, { sku: { contains: s, mode: "insensitive" } }, { barcode: s }] } : {}) },
    include: { unit: { select: { shortName: true, allowDecimal: true } }, inventory: { select: { qtyOnHand: true } } },
    orderBy: { name: "asc" }, take: a.ids?.length ? 200 : 30,
  });
  let prices = new Map<string, { price: Dec }>();
  if (a.customerId) {
    const c = await prisma.customer.findUnique({ where: { id: a.customerId } });
    if (c) prices = await resolvePrices(prisma, { customerId: c.id, channel: channelFor(c, a.channel), date: a.date ?? todayISO(), productIds: products.map((p) => p.id) });
  }
  const pending = await pendingByProduct(products.map((p) => p.id));
  return products.map((p) => ({
    id: p.id, code: p.code, name: p.name, unit: p.unit, vatRate: (p.vatRate ?? 0).toString(), pending: qtyStr(pending.get(p.id) ?? 0),
    stock: qtyStr(p.inventory.reduce((x, i) => x.plus(dec(i.qtyOnHand.toString())), new D(0))),
    price: moneyStr(prices.get(p.id)?.price ?? dec((a.channel === "WHOLESALE" ? p.wholesalePrice : p.retailPrice).toString())),
  }));
}
