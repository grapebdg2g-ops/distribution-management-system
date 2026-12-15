import "server-only";
import { prisma, withTx, Prisma, type Db, type Tx } from "../../db";
import { AppError, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { postJournal, type JournalLineInput } from "../../posting/journal";
import { nextDocNumber } from "../../posting/numbering";
import { applyStock, planStock } from "../../posting/stock";
import { assertNotBackdated, withBackdatingAudit } from "../../posting/backdating";
import { proportional } from "@/lib/purchase-calc";
import { D, costStr, dec, moneyStr } from "@/lib/money";
import { dbDateToISO, isoToDbDate, todayISO } from "@/lib/dates";
import { purchaseReturnSchema, redateSchema, type PurchaseReturnInput } from "@/lib/validation/purchases";
import { assertNotFuture, draftNo, refreshPaymentStatus } from "./service";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * Purchase returns (goods sent back to the supplier).
 *
 * Each returned unit is valued from its purchase line:
 *   credit from supplier = share of the line's net value (what the supplier charged)
 *   stock removed        = share of the line's landed value (what entered inventory)
 * The last units of a line take whatever value remains, so a full return clears the line exactly.
 * Journal: Dr AP (or the refund account) credit · Cr Inventory stock value · difference to
 * Stock Loss (capitalised costs that cannot be recovered) or Other Income.
 */

/** Quantities and values already returned per purchase line (posted returns only). */
async function returnedSoFar(db: Db, purchaseId: string) {
  const items = await db.purchaseReturnItem.findMany({
    where: { return: { purchaseId, status: "POSTED" } },
    select: { id: true, purchaseItemId: true, qty: true, lineTotal: true },
  });
  const moves = items.length
    ? await db.stockMovement.findMany({ where: { sourceType: "PURCHASE_RETURN", sourceLineId: { in: items.map((i) => i.id) } }, select: { sourceLineId: true, totalCost: true } })
    : [];
  const out = new Map<string, { qty: InstanceType<typeof D>; credit: InstanceType<typeof D>; value: InstanceType<typeof D> }>();
  for (const i of items) {
    const k = i.purchaseItemId!;
    const cur = out.get(k) ?? { qty: new D(0), credit: new D(0), value: new D(0) };
    const mv = moves.filter((m) => m.sourceLineId === i.id).reduce((a, m) => a.plus(dec(m.totalCost.toString()).abs()), new D(0));
    out.set(k, { qty: cur.qty.plus(dec(i.qty.toString())), credit: cur.credit.plus(dec(i.lineTotal.toString())), value: cur.value.plus(mv) });
  }
  return out;
}

async function loadPurchaseForReturn(db: Db, purchaseId: string) {
  const p = await db.purchase.findUnique({ where: { id: purchaseId }, include: { items: { include: { product: { select: { name: true } } } }, supplier: true } });
  if (!p) throw new AppError("VALIDATION_ERROR", "Purchase not found", { fieldErrors: { purchaseId: ["Purchase not found"] } });
  if (p.status !== "POSTED") throw rule("Goods can only be returned against a posted purchase");
  return p;
}

/** Validate quantities against what is still returnable and price each line. */
async function priceLines(db: Db, v: PurchaseReturnInput) {
  const p = await loadPurchaseForReturn(db, v.purchaseId);
  if (v.date < dbDateToISO(p.date)) throw new AppError("VALIDATION_ERROR", "A return cannot be dated before its purchase", { fieldErrors: { date: ["Before the purchase date"] } });
  const done = await returnedSoFar(db, p.id);
  const seen = new Set<string>();
  const lines = v.items.map((it, n) => {
    if (seen.has(it.purchaseItemId)) throw new AppError("VALIDATION_ERROR", `Line ${n + 1}: the same purchase line appears twice`);
    seen.add(it.purchaseItemId);
    const pi = p.items.find((i) => i.id === it.purchaseItemId);
    if (!pi) throw new AppError("VALIDATION_ERROR", `Line ${n + 1}: not a line of this purchase`);
    const prev = done.get(pi.id) ?? { qty: new D(0), credit: new D(0), value: new D(0) };
    const remaining = dec(pi.qty.toString()).minus(prev.qty);
    const q = dec(it.qty);
    if (q.gt(remaining)) throw rule(`${pi.product.name}: only ${remaining.toString()} can still be returned`);
    const credit = proportional(pi.netValue.toString(), pi.qty.toString(), prev.qty, prev.credit, q);
    const value = proportional(pi.landedValue.toString(), pi.qty.toString(), prev.qty, prev.value, q);
    return { pi, qty: q, credit, value };
  });
  if (v.refundAccountId) {
    const acc = await db.moneyAccount.findUnique({ where: { id: v.refundAccountId } });
    if (!acc || !acc.isActive) throw new AppError("VALIDATION_ERROR", "Select an active refund account", { fieldErrors: { refundAccountId: ["Select an active account"] } });
  }
  return { p, lines };
}

export async function createPurchaseReturn(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(purchaseReturnSchema, raw);
  assertNotFuture(v.date);
  return withTx(async (tx) => {
    const { p, lines } = await priceLines(tx, v);
    const r = await tx.purchaseReturn.create({
      data: {
        returnNo: draftNo(), date: isoToDbDate(v.date), purchaseId: p.id, supplierId: p.supplierId, warehouseId: p.warehouseId,
        total: moneyStr(lines.reduce((a, l) => a.plus(l.credit), new D(0))), refundAccountId: v.refundAccountId, reason: v.reason, createdById: actor.user.id,
        items: { create: lines.map((l) => ({ purchaseItemId: l.pi.id, productId: l.pi.productId, qty: l.qty.toString(), rate: costStr(l.credit.div(l.qty)), lineTotal: moneyStr(l.credit) })) },
      },
    });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "PurchaseReturn", entityId: r.id, after: v, ...meta });
    return r;
  });
}

async function lockReturn(tx: Tx, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "purchase_returns" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw notFound("Purchase return");
  return tx.purchaseReturn.findUniqueOrThrow({ where: { id }, include: { items: true } });
}

export async function deletePurchaseReturn(actor: AuthContext, id: string, meta: Meta) {
  return withTx(async (tx) => {
    const r = await lockReturn(tx, id);
    if (r.status !== "DRAFT") throw rule("Posted returns are never deleted");
    await tx.approvalRequest.updateMany({ where: { entity: "PurchaseReturn", entityId: id, status: "PENDING" }, data: { status: "CANCELLED", decisionNote: "Draft deleted" } });
    await tx.purchaseReturn.delete({ where: { id } });
    await audit(tx, { userId: actor.user.id, action: "DELETE", entity: "PurchaseReturn", entityId: id, before: r, ...meta });
    return { id };
  });
}

/** Post a draft return. Back-dated returns are refused (and audited); `useTodayDate` re-dates the draft to today. */
export async function postPurchaseReturn(actor: AuthContext, id: string, meta: Meta, raw?: unknown) {
  const opts = parseInput(redateSchema, raw ?? {});
  const draft = await prisma.purchaseReturn.findUnique({ where: { id } });
  if (!draft) throw notFound("Purchase return");
  if (draft.status !== "DRAFT") throw rule(`This return is already ${draft.status.toLowerCase()}`);
  const draftDate = dbDateToISO(draft.date);
  const dateISO = opts.useTodayDate ? todayISO() : draftDate;
  assertNotFuture(dateISO);

  return withBackdatingAudit(actor, { entity: "PurchaseReturn", entityId: id }, meta, () => withTx(async (tx) => {
    const r = await lockReturn(tx, id);
    if (r.status !== "DRAFT") throw rule(`This return is already ${r.status.toLowerCase()}`);
    // Serialize returns of the same purchase so the returnable quantity cannot be exceeded concurrently.
    await tx.$queryRaw`SELECT "id" FROM "purchases" WHERE "id" = ${r.purchaseId} FOR UPDATE`;
    await assertNotBackdated(tx, { warehouseId: r.warehouseId, productIds: r.items.map((i) => i.productId), date: dateISO, label: "This purchase return" });
    if (dateISO !== dbDateToISO(r.date)) await tx.purchaseReturn.update({ where: { id }, data: { date: isoToDbDate(dateISO) } });
    const v: PurchaseReturnInput = { purchaseId: r.purchaseId!, date: dateISO, reason: r.reason ?? "", refundAccountId: r.refundAccountId, items: r.items.map((i) => ({ purchaseItemId: i.purchaseItemId!, qty: i.qty.toString() })) };
    const { p, lines } = await priceLines(tx, v);

    const returnNo = await nextDocNumber(tx, "PURCHASE_RETURN", dateISO);
    const byPi = new Map(r.items.map((i) => [i.purchaseItemId, i]));
    const plan = await planStock(tx, {
      warehouseId: r.warehouseId, date: dateISO, type: "PURCHASE_RETURN", sourceType: "PURCHASE_RETURN", sourceId: id, userId: actor.user.id,
      lines: lines.map((l) => ({ productId: l.pi.productId, qty: l.qty.negated(), value: l.value, sourceLineId: byPi.get(l.pi.id)!.id })),
    });
    const stockOut = plan.totalValue.negated();
    const credit = lines.reduce((a, l) => a.plus(l.credit), new D(0));
    const diff = stockOut.minus(credit);

    const jl: JournalLineInput[] = [];
    if (credit.gt(0)) {
      if (r.refundAccountId) {
        const acc = await tx.moneyAccount.findUniqueOrThrow({ where: { id: r.refundAccountId } });
        jl.push({ account: { id: acc.coaId }, debit: credit, memo: "Refund from supplier" });
      } else {
        jl.push({ account: { key: "AP" }, debit: credit, supplierId: r.supplierId, memo: `Credit for return against ${p.purchaseNo}` });
      }
    }
    if (diff.gt(0)) jl.push({ account: { key: "STOCK_LOSS" }, debit: diff, memo: "Purchase costs not recovered on return" });
    if (diff.lt(0)) jl.push({ account: { key: "OTHER_INCOME" }, credit: diff.abs(), memo: "Return credit above stock value" });
    if (stockOut.gt(0)) jl.push({ account: { key: "INVENTORY" }, credit: stockOut, memo: `Stock returned ${returnNo}` });
    const je = jl.length >= 2
      ? await postJournal(tx, { date: dateISO, source: "PURCHASE_RETURN", sourceId: id, narration: `Purchase return ${returnNo} to ${p.supplier.companyName}`, userId: actor.user.id, lines: jl })
      : null;
    await applyStock(tx, plan, je?.id ?? null);

    for (const l of lines) {
      const ri = byPi.get(l.pi.id)!;
      await tx.purchaseReturnItem.update({ where: { id: ri.id }, data: { rate: costStr(l.credit.div(l.qty)), lineTotal: moneyStr(l.credit) } });
    }
    await tx.purchaseReturn.update({ where: { id }, data: { returnNo, status: "POSTED", total: moneyStr(credit), journalEntryId: je?.id ?? null } });
    if (!r.refundAccountId) await refreshPaymentStatus(tx, [p.id]);
    await audit(tx, { userId: actor.user.id, action: "POST", entity: "PurchaseReturn", entityId: id, after: { returnNo, date: dateISO, ...(dateISO !== draftDate ? { dateChangedFrom: draftDate } : {}), credit: moneyStr(credit), stockValue: moneyStr(stockOut) }, ...meta });
    return { id, status: "POSTED" as const, returnNo };
  }));
}

export async function listPurchaseReturns(q: ListQuery & { supplierId?: string; status?: string }) {
  const where: Prisma.PurchaseReturnWhereInput = {
    ...(q.supplierId ? { supplierId: q.supplierId } : {}),
    ...(q.status ? { status: q.status as never } : {}),
    ...(q.search ? { OR: [{ returnNo: { contains: q.search, mode: "insensitive" } }, { supplier: { companyName: { contains: q.search, mode: "insensitive" } } }, { purchase: { purchaseNo: { contains: q.search, mode: "insensitive" } } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.purchaseReturn.findMany({ where, include: { supplier: { select: { companyName: true } }, purchase: { select: { purchaseNo: true } } }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.purchaseReturn.count({ where }),
  ]);
  return { rows, total };
}

export async function getPurchaseReturn(id: string) {
  const r = await prisma.purchaseReturn.findUnique({
    where: { id },
    include: {
      supplier: true, purchase: { select: { id: true, purchaseNo: true, date: true } },
      items: { include: { product: { select: { code: true, name: true, unit: { select: { shortName: true } } } } } },
      journalEntry: { select: { entryNo: true } },
    },
  });
  if (!r) throw notFound("Purchase return");
  const refund = r.refundAccountId ? await prisma.moneyAccount.findUnique({ where: { id: r.refundAccountId }, select: { name: true } }) : null;
  const approval = await prisma.approvalRequest.findFirst({ where: { entity: "PurchaseReturn", entityId: id }, orderBy: { createdAt: "desc" }, select: { id: true, status: true, decisionNote: true } });
  return { ...r, refundAccountName: refund?.name ?? null, approval };
}
