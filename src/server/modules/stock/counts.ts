import "server-only";
import { prisma, withTx, Prisma, type Tx } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { can, type AuthContext } from "../../auth/session";
import { parseInput } from "../../validate";
import type { ListQuery } from "../../http/handler";
import { assertNotBackdated, withBackdatingAudit } from "../../posting/backdating";
import { nextDocNumber } from "../../posting/numbering";
import { defaultWarehouse } from "../warehouse/service";
import { assertNotFuture, draftNo, isDraftNo } from "../purchases/service";
import { submitAdjustment } from "./service";
import { D, costStr, dec, qtyStr } from "@/lib/money";
import { dbDateToISO, isoToDbDate, todayISO } from "@/lib/dates";
import { countCreateSchema, countUpdateSchema } from "@/lib/validation/stock";
import { redateSchema } from "@/lib/validation/purchases";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * Stock count sheets (plan §1.8). A sheet snapshots the system quantity of each product; the counter
 * enters what is on the shelf. Submitting turns the variances into a "Physical count" stock adjustment
 * that goes through the Phase 2 approval: maker ≠ checker, approvals:APPROVE plus stock:APPROVE, never
 * the counter, no negative stock, Option A back-dating. Gains are valued at the current average cost.
 * The sheet is posted (and numbered) when its adjustment is approved and posted.
 */

async function lockCount(tx: Tx, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "stock_counts" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw notFound("Stock count");
  return tx.stockCount.findUniqueOrThrow({ where: { id }, include: { items: { orderBy: { id: "asc" } } } });
}

async function snapshot(db: Tx | typeof prisma, warehouseId: string, productIds: string[]) {
  const inv = await db.inventory.findMany({ where: { warehouseId, productId: { in: productIds } }, select: { productId: true, qtyOnHand: true, avgCost: true } });
  return new Map(inv.map((i) => [i.productId, { qty: dec(i.qtyOnHand.toString()), avg: dec(i.avgCost.toString()) }]));
}

const pendingOf = (db: Tx | typeof prisma, adjustmentId: string) =>
  db.approvalRequest.findFirst({ where: { entity: "StockAdjustment", entityId: adjustmentId, status: "PENDING" } });

/** While the sheet is still a draft: an unposted adjustment from an earlier submission is withdrawn. */
async function assertEditable(tx: Tx, actor: AuthContext, c: Awaited<ReturnType<typeof lockCount>>, meta: Meta, why: string) {
  if (c.status !== "DRAFT") throw rule("This count is already posted. Record any later difference with a new count or an adjustment.");
  if (c.createdById !== actor.user.id && !can(actor, "stock", "EDIT")) throw forbidden();
  if (!c.adjustmentId) return;
  if (await pendingOf(tx, c.adjustmentId)) throw rule("This count is waiting for approval and cannot be changed.", { code: "COUNT_PENDING_APPROVAL" });
  const adj = await tx.stockAdjustment.findUnique({ where: { id: c.adjustmentId } });
  await tx.stockCount.update({ where: { id: c.id }, data: { adjustmentId: null } });
  if (adj && adj.status === "DRAFT") {
    await tx.stockAdjustment.delete({ where: { id: adj.id } });
    await audit(tx, { userId: actor.user.id, action: "DELETE", entity: "StockAdjustment", entityId: adj.id, before: adj, after: { why: `Count sheet ${why}` }, ...meta });
  }
}

export async function createCount(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(countCreateSchema, raw);
  assertNotFuture(v.date);
  const wh = await defaultWarehouse();
  const products = await prisma.product.findMany({
    where: {
      status: "ACTIVE",
      ...(v.productIds?.length ? { id: { in: v.productIds } } : {}),
      ...(v.categoryId ? { OR: [{ categoryId: v.categoryId }, { subcategoryId: v.categoryId }] } : {}),
    },
    select: { id: true }, orderBy: { name: "asc" }, take: 2001,
  });
  if (!products.length) throw new AppError("VALIDATION_ERROR", "No active products to count", { fieldErrors: { categoryId: ["No active products here"] } });
  if (products.length > 2000) throw new AppError("VALIDATION_ERROR", "Count at most 2,000 products on one sheet: choose a category");
  return withTx(async (tx) => {
    const snap = await snapshot(tx, wh.id, products.map((p) => p.id));
    const c = await tx.stockCount.create({
      data: {
        countNo: draftNo(), date: isoToDbDate(v.date), warehouseId: wh.id, note: v.note, createdById: actor.user.id,
        items: { create: products.map((p) => { const q = qtyStr(snap.get(p.id)?.qty ?? 0); return { productId: p.id, systemQty: q, countedQty: q }; }) },
      },
    });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "StockCount", entityId: c.id, after: { date: v.date, products: products.length, categoryId: v.categoryId }, ...meta });
    return { id: c.id };
  });
}

export async function updateCount(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(countUpdateSchema, raw);
  return withTx(async (tx) => {
    const c = await lockCount(tx, id);
    await assertEditable(tx, actor, c, meta, "edited");
    const units = await tx.product.findMany({ where: { id: { in: c.items.map((i) => i.productId) } }, select: { id: true, name: true, unit: { select: { allowDecimal: true, name: true } } } });
    const unit = new Map(units.map((u) => [u.id, u]));
    const changes: { productId: string; from: string; to: string }[] = [];
    for (const it of v.items) {
      const line = c.items.find((i) => i.productId === it.productId);
      if (!line) throw new AppError("VALIDATION_ERROR", "A product is not on this count sheet");
      const u = unit.get(it.productId)!;
      if (!u.unit.allowDecimal && !dec(it.countedQty).isInteger()) throw new AppError("VALIDATION_ERROR", `${u.name} is counted in whole ${u.unit.name.toLowerCase()}s`);
      if (!dec(it.countedQty).equals(dec(line.countedQty.toString()))) {
        changes.push({ productId: it.productId, from: qtyStr(line.countedQty.toString()), to: qtyStr(it.countedQty) });
        await tx.stockCountItem.update({ where: { id: line.id }, data: { countedQty: qtyStr(it.countedQty) } });
      }
    }
    await tx.stockCount.update({ where: { id }, data: { note: v.note } });
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "StockCount", entityId: id, after: { changes, note: v.note }, ...meta });
    return { id, changed: changes.length };
  });
}

/** Take the system quantities again (when counting starts later than the sheet was made). Counted quantities stay. */
export async function refreshCount(actor: AuthContext, id: string, meta: Meta) {
  return withTx(async (tx) => {
    const c = await lockCount(tx, id);
    await assertEditable(tx, actor, c, meta, "refreshed");
    const snap = await snapshot(tx, c.warehouseId, c.items.map((i) => i.productId));
    const changes: { productId: string; from: string; to: string }[] = [];
    for (const line of c.items) {
      const now = qtyStr(snap.get(line.productId)?.qty ?? 0);
      if (dec(now).equals(dec(line.systemQty.toString()))) continue;
      changes.push({ productId: line.productId, from: qtyStr(line.systemQty.toString()), to: now });
      await tx.stockCountItem.update({ where: { id: line.id }, data: { systemQty: now } });
    }
    await tx.stockCount.update({ where: { id }, data: { date: isoToDbDate(todayISO()) } });
    await audit(tx, { userId: actor.user.id, action: "REFRESH_SNAPSHOT", entity: "StockCount", entityId: id, after: { changes }, ...meta });
    return { id, changed: changes.length };
  });
}

export async function deleteCount(actor: AuthContext, id: string, meta: Meta) {
  return withTx(async (tx) => {
    const c = await lockCount(tx, id);
    if (c.status !== "DRAFT") throw rule("Posted counts are never deleted");
    if (c.createdById !== actor.user.id && !can(actor, "stock", "DELETE")) throw forbidden();
    await assertEditable(tx, actor, c, meta, "deleted");
    await tx.stockCount.delete({ where: { id } });
    await audit(tx, { userId: actor.user.id, action: "DELETE", entity: "StockCount", entityId: id, before: { ...c, items: c.items.length }, ...meta });
    return { id };
  });
}

/**
 * Submit for approval: the variances (counted − system snapshot) become a "Physical count" adjustment.
 * With no variance the sheet is simply closed as posted: nothing changes in stock or the books.
 */
export async function submitCount(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const opts = parseInput(redateSchema, raw ?? {});
  const c0 = await prisma.stockCount.findUnique({ where: { id }, include: { items: true } });
  if (!c0) throw notFound("Stock count");
  const draftDate = dbDateToISO(c0.date);
  const dateISO = opts.useTodayDate ? todayISO() : draftDate;
  assertNotFuture(dateISO);
  const variances = c0.items.filter((i) => !dec(i.countedQty.toString()).equals(dec(i.systemQty.toString())));
  if (variances.length) {
    await withBackdatingAudit(actor, { entity: "StockCount", entityId: id }, meta, () =>
      assertNotBackdated(prisma, { warehouseId: c0.warehouseId, productIds: variances.map((i) => i.productId), date: dateISO, label: "This stock count" }));
  }

  const made = await withTx(async (tx) => {
    const c = await lockCount(tx, id);
    await assertEditable(tx, actor, c, meta, "submitted again");
    if (dateISO !== draftDate) await tx.stockCount.update({ where: { id }, data: { date: isoToDbDate(dateISO) } });
    const diff = c.items.map((i) => ({ ...i, delta: dec(i.countedQty.toString()).minus(dec(i.systemQty.toString())) })).filter((i) => !i.delta.isZero());
    if (!diff.length) {
      const countNo = await nextDocNumber(tx, "STOCK_COUNT", dateISO);
      await tx.stockCount.update({ where: { id }, data: { status: "POSTED", countNo } });
      await audit(tx, { userId: actor.user.id, action: "CLOSE_NO_VARIANCE", entity: "StockCount", entityId: id, after: { countNo, products: c.items.length }, ...meta });
      return null;
    }
    const snap = await snapshot(tx, c.warehouseId, diff.map((i) => i.productId));
    const names = new Map((await tx.product.findMany({ where: { id: { in: diff.map((i) => i.productId) } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
    const items = diff.map((i) => {
      if (i.delta.lte(0)) return { productId: i.productId, qty: qtyStr(i.delta), unitCost: null, note: "Physical count" };
      const avg = snap.get(i.productId)?.avg ?? new D(0);
      if (avg.lte(0)) throw new AppError("BUSINESS_RULE", `${names.get(i.productId)}: there is no average cost to value the extra stock. Record it with a stock adjustment giving a unit cost.`, { code: "COUNT_GAIN_NO_COST" });
      return { productId: i.productId, qty: qtyStr(i.delta), unitCost: costStr(avg), note: "Physical count" };
    });
    const adj = await tx.stockAdjustment.create({
      data: {
        adjustmentNo: draftNo(), date: isoToDbDate(dateISO), warehouseId: c.warehouseId, reason: "PHYSICAL_COUNT",
        note: `From stock count${c.note ? `: ${c.note}` : ""}`.slice(0, 500), createdById: actor.user.id, items: { create: items },
      },
    });
    await tx.stockCount.update({ where: { id }, data: { adjustmentId: adj.id } });
    await audit(tx, { userId: actor.user.id, action: "SUBMIT", entity: "StockCount", entityId: id, after: { adjustmentId: adj.id, date: dateISO, lines: items }, ...meta });
    return adj.id;
  });
  if (!made) return { id, status: "POSTED" as const, adjustmentId: null };
  const r = await submitAdjustment(actor, made, meta, {});
  return { id, status: r.status, adjustmentId: made };
}

export async function listCounts(q: ListQuery & { status?: string }) {
  const where: Prisma.StockCountWhereInput = {
    ...(q.status ? { status: q.status as never } : {}),
    ...(q.search?.trim() ? { countNo: { contains: q.search.trim(), mode: "insensitive" } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.stockCount.findMany({ where, include: { _count: { select: { items: true } } }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.stockCount.count({ where }),
  ]);
  const ids = rows.map((r) => r.id);
  const [users, pending, lines] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: [...new Set(rows.flatMap((r) => [r.createdById, r.approvedById].filter(Boolean) as string[]))] } }, select: { id: true, fullName: true } }),
    prisma.approvalRequest.findMany({ where: { entity: "StockAdjustment", entityId: { in: rows.map((r) => r.adjustmentId).filter(Boolean) as string[] }, status: "PENDING" }, select: { entityId: true } }),
    prisma.stockCountItem.findMany({ where: { countId: { in: ids } }, select: { countId: true, systemQty: true, countedQty: true } }),
  ]);
  const name = new Map(users.map((u) => [u.id, u.fullName]));
  const waiting = new Set(pending.map((p) => p.entityId));
  return {
    total,
    rows: rows.map((r) => ({
      ...r, isDraft: isDraftNo(r.countNo), createdBy: name.get(r.createdById) ?? "", approvedBy: r.approvedById ? name.get(r.approvedById) ?? "" : null,
      awaitingApproval: !!r.adjustmentId && waiting.has(r.adjustmentId),
      variances: lines.filter((l) => l.countId === r.id && !l.systemQty.equals(l.countedQty)).length,
    })),
  };
}

export async function getCount(id: string) {
  const c = await prisma.stockCount.findUnique({
    where: { id },
    include: { items: { orderBy: { product: { name: "asc" } }, include: { product: { select: { id: true, code: true, name: true, unit: { select: { shortName: true, allowDecimal: true } }, inventory: { select: { qtyOnHand: true, avgCost: true } } } } } } },
  });
  if (!c) throw notFound("Stock count");
  const [users, adjustment] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: [c.createdById, c.approvedById].filter(Boolean) as string[] } }, select: { id: true, fullName: true } }),
    c.adjustmentId ? prisma.stockAdjustment.findUnique({ where: { id: c.adjustmentId }, select: { id: true, adjustmentNo: true, status: true } }) : null,
  ]);
  const approvals = c.adjustmentId ? await prisma.approvalRequest.findMany({ where: { entity: "StockAdjustment", entityId: c.adjustmentId }, orderBy: { createdAt: "desc" }, include: { decidedBy: { select: { fullName: true } } } }) : [];
  const name = new Map(users.map((u) => [u.id, u.fullName]));
  return {
    ...c, isDraft: isDraftNo(c.countNo), createdBy: name.get(c.createdById) ?? "", approvedBy: c.approvedById ? name.get(c.approvedById) ?? "" : null,
    adjustment, pending: approvals.find((a) => a.status === "PENDING") ?? null, lastRejected: approvals[0]?.status === "REJECTED" ? approvals[0] : null,
    items: c.items.map((i) => {
      const now = i.product.inventory.reduce((a, x) => a.plus(dec(x.qtyOnHand.toString())), new D(0));
      return { ...i, currentQty: qtyStr(now), movedSinceSnapshot: !now.equals(dec(i.systemQty.toString())), variance: qtyStr(dec(i.countedQty.toString()).minus(dec(i.systemQty.toString()))) };
    }),
  };
}
