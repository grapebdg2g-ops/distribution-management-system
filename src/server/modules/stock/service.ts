import "server-only";
import { prisma, withTx, Prisma, type Tx } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { can, type AuthContext } from "../../auth/session";
import { parseInput } from "../../validate";
import type { ListQuery } from "../../http/handler";
import { postJournal, type JournalLineInput } from "../../posting/journal";
import { nextDocNumber } from "../../posting/numbering";
import { systemAccount } from "../../posting/accounts";
import { accountBalance } from "../../posting/ledger";
import { applyStock, planStock, type StockLineInput, type StockPlan } from "../../posting/stock";
import { assertNotBackdated, withBackdatingAudit } from "../../posting/backdating";
import { requestApproval, APPROVAL_LABELS } from "../approvals/service";
import { notifyLowStock, stockCrossings, type StockCrossing } from "../sales/low-stock";
import { defaultWarehouse } from "../warehouse/service";
import { assertNotFuture, draftNo, isDraftNo } from "../purchases/service";
import { D, dec, moneyStr, qtyStr, costStr } from "@/lib/money";
import { dbDateToISO, isoToDbDate, isValidISODate, todayISO } from "@/lib/dates";
import { adjustmentSchema, ADJUSTMENT_REASONS, type AdjustmentInput } from "@/lib/validation/stock";
import { redateSchema } from "@/lib/validation/purchases";
import type { StockMovementType } from "@/generated/prisma/enums";

type Meta = { ip?: string | null; requestId?: string | null };

// ───────────────────────────── Stock levels & valuation ─────────────────────────────

export type StockFilter = ListQuery & { categoryId?: string; brandId?: string; state?: string; asOf?: string };

type LevelRow = {
  id: string; code: string; name: string; category: string | null; brand: string | null; unit: string;
  minStock: string; qty: string; value: string; avgCost: string; lastMovement: Date | null;
};

/**
 * Quantity and value per product, built from the stock ledger (never from editable fields).
 * With asOf, only movements dated on or before that day count (historical valuation).
 */
async function levels(q: StockFilter, paginate: boolean) {
  const asOf = q.asOf && isValidISODate(q.asOf) ? q.asOf : null;
  const wh = await defaultWarehouse();
  const conds: Prisma.Sql[] = [Prisma.sql`TRUE`];
  if (q.search) {
    const s = `%${q.search}%`;
    conds.push(Prisma.sql`(p."name" ILIKE ${s} OR p."code" ILIKE ${s} OR p."sku" ILIKE ${s} OR p."barcode" = ${q.search})`);
  }
  if (q.categoryId) conds.push(Prisma.sql`(p."categoryId" = ${q.categoryId} OR p."subcategoryId" = ${q.categoryId})`);
  if (q.brandId) conds.push(Prisma.sql`p."brandId" = ${q.brandId}`);
  const having: Prisma.Sql[] = [Prisma.sql`TRUE`];
  if (q.state === "in") having.push(Prisma.sql`COALESCE(SUM(m."qty"),0) > 0`);
  if (q.state === "out") having.push(Prisma.sql`COALESCE(SUM(m."qty"),0) = 0`);
  if (q.state === "low") having.push(Prisma.sql`p."minStock" > 0 AND COALESCE(SUM(m."qty"),0) <= p."minStock"`);
  if (q.state === "moved") having.push(Prisma.sql`COUNT(m."id") > 0`);
  const dateCond = asOf ? Prisma.sql`AND m."movementDate" <= ${isoToDbDate(asOf)}` : Prisma.empty;
  const sorts: Record<string, Prisma.Sql> = {
    name: Prisma.sql`p."name"`, code: Prisma.sql`p."code"`, qty: Prisma.sql`qty`, value: Prisma.sql`value`,
  };
  const order = sorts[q.sort ?? "name"] ?? sorts.name;
  const dir = q.dir === "desc" ? Prisma.sql`DESC` : Prisma.sql`ASC`;
  const base = Prisma.sql`
    FROM "products" p
    JOIN "units" u ON u."id" = p."unitId"
    LEFT JOIN "product_categories" c ON c."id" = p."categoryId"
    LEFT JOIN "brands" b ON b."id" = p."brandId"
    LEFT JOIN "stock_movements" m ON m."productId" = p."id" AND m."warehouseId" = ${wh.id} ${dateCond}
    WHERE ${Prisma.join(conds, " AND ")}
    GROUP BY p."id", u."shortName", c."name", b."name"
    HAVING ${Prisma.join(having, " AND ")}`;
  const rows = await prisma.$queryRaw<LevelRow[]>`
    SELECT p."id", p."code", p."name", c."name" AS category, b."name" AS brand, u."shortName" AS unit, p."minStock"::text AS "minStock",
      COALESCE(SUM(m."qty"),0)::text AS qty, COALESCE(SUM(m."totalCost"),0)::text AS value,
      CASE WHEN COALESCE(SUM(m."qty"),0) > 0 THEN ROUND(COALESCE(SUM(m."totalCost"),0) / SUM(m."qty"), 4) ELSE 0 END::text AS "avgCost",
      MAX(m."movementDate") AS "lastMovement"
    ${base}
    ORDER BY ${order} ${dir}, p."id"
    ${paginate ? Prisma.sql`LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}` : Prisma.empty}`;
  const agg = await prisma.$queryRaw<{ n: bigint; qty: string; value: string }[]>`
    SELECT COUNT(*)::bigint AS n, COALESCE(SUM(t.qty),0)::text AS qty, COALESCE(SUM(t.value),0)::text AS value
    FROM (SELECT COALESCE(SUM(m."qty"),0) AS qty, COALESCE(SUM(m."totalCost"),0) AS value ${base}) t`;
  return {
    rows: rows.map((r) => ({ ...r, isLow: dec(r.minStock).gt(0) && dec(r.qty).lte(dec(r.minStock)), lastMovement: r.lastMovement ? dbDateToISO(r.lastMovement) : null })),
    total: Number(agg[0]?.n ?? 0),
    totals: { qty: qtyStr(agg[0]?.qty ?? "0"), value: moneyStr(agg[0]?.value ?? "0") },
    asOf,
  };
}

export const listStock = (q: StockFilter) => levels(q, true);
export const allStock = (q: StockFilter) => levels({ ...q, page: 1, pageSize: 100000 }, false);

/** Stock value from the ledger vs the Inventory account in the books: must agree. */
export async function valuationCheck(asOf?: string) {
  const day = asOf && isValidISODate(asOf) ? asOf : todayISO();
  const [stock] = await prisma.$queryRaw<{ value: string }[]>`
    SELECT COALESCE(SUM("totalCost"),0)::text AS value FROM "stock_movements" WHERE "movementDate" <= ${isoToDbDate(day)}`;
  const inv = await systemAccount(prisma, "INVENTORY");
  const gl = await accountBalance(prisma, inv.id, day);
  return { asOf: day, stockLedger: moneyStr(stock.value), generalLedger: moneyStr(gl.toString()), matches: dec(stock.value).eq(gl) };
}

// ───────────────────────────── Movements ledger ─────────────────────────────

export type MovementFilter = ListQuery & { productId?: string; type?: string; from?: string; to?: string };

export async function listMovements(q: MovementFilter) {
  const where: Prisma.StockMovementWhereInput = {
    ...(q.productId ? { productId: q.productId } : {}),
    ...(q.type ? { type: q.type as StockMovementType } : {}),
    ...(q.from || q.to ? { movementDate: { ...(q.from && isValidISODate(q.from) ? { gte: isoToDbDate(q.from) } : {}), ...(q.to && isValidISODate(q.to) ? { lte: isoToDbDate(q.to) } : {}) } } : {}),
    ...(q.search ? { product: { OR: [{ name: { contains: q.search, mode: "insensitive" } }, { code: { contains: q.search, mode: "insensitive" } }] } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.stockMovement.findMany({
      where,
      include: { product: { select: { code: true, name: true, unit: { select: { shortName: true } } } }, journalEntry: { select: { entryNo: true } } },
      orderBy: q.productId ? [{ createdAt: "asc" }, { id: "asc" }] : [{ createdAt: "desc" }, { id: "desc" }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
    prisma.stockMovement.count({ where }),
  ]);
  const refs = await documentRefs(rows.map((r) => ({ sourceType: r.sourceType, sourceId: r.sourceId })));
  return { rows: rows.map((r) => ({ ...r, ref: refs.get(r.sourceId) ?? null })), total };
}

/** Document number and link for each movement source. */
async function documentRefs(src: { sourceType: string; sourceId: string }[]) {
  const ids = (t: string[]) => [...new Set(src.filter((s) => t.includes(s.sourceType)).map((s) => s.sourceId))];
  const out = new Map<string, { no: string; href: string | null }>();
  const [p, r, a, j] = await Promise.all([
    prisma.purchase.findMany({ where: { id: { in: ids(["PURCHASE", "PURCHASE_REVERSAL"]) } }, select: { id: true, purchaseNo: true } }),
    prisma.purchaseReturn.findMany({ where: { id: { in: ids(["PURCHASE_RETURN"]) } }, select: { id: true, returnNo: true } }),
    prisma.stockAdjustment.findMany({ where: { id: { in: ids(["STOCK_ADJUSTMENT"]) } }, select: { id: true, adjustmentNo: true } }),
    prisma.importJob.findMany({ where: { id: { in: ids(["OPENING_STOCK"]) } }, select: { id: true, fileName: true } }),
  ]);
  p.forEach((x) => out.set(x.id, { no: x.purchaseNo, href: `/purchases/${x.id}` }));
  r.forEach((x) => out.set(x.id, { no: x.returnNo, href: `/purchases/returns/${x.id}` }));
  a.forEach((x) => out.set(x.id, { no: x.adjustmentNo, href: `/stock/adjustments/${x.id}` }));
  j.forEach((x) => out.set(x.id, { no: `Opening stock (${x.fileName})`, href: null }));
  return out;
}

/** One product's stock card: opening position, movements with running balance, closing. */
export async function productStockCard(productId: string, from?: string, to?: string) {
  const product = await prisma.product.findUnique({ where: { id: productId }, include: { unit: true } });
  if (!product) throw notFound("Product");
  const fromD = from && isValidISODate(from) ? isoToDbDate(from) : null;
  const toD = to && isValidISODate(to) ? isoToDbDate(to) : null;
  const opening = fromD
    ? await prisma.stockMovement.aggregate({ where: { productId, movementDate: { lt: fromD } }, _sum: { qty: true, totalCost: true } })
    : { _sum: { qty: null, totalCost: null } };
  const moves = await prisma.stockMovement.findMany({
    where: { productId, movementDate: { ...(fromD ? { gte: fromD } : {}), ...(toD ? { lte: toD } : {}) } },
    orderBy: [{ movementDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    take: 2000,
  });
  const refs = await documentRefs(moves);
  let qty = dec(opening._sum.qty?.toString() ?? "0");
  let value = dec(opening._sum.totalCost?.toString() ?? "0");
  const openingRow = { qty: qtyStr(qty), value: moneyStr(value) };
  const rows = moves.map((m) => {
    qty = qty.plus(dec(m.qty.toString()));
    value = value.plus(dec(m.totalCost.toString()));
    return { ...m, ref: refs.get(m.sourceId) ?? null, balanceQty: qtyStr(qty), balanceValue: moneyStr(value) };
  });
  return { product, opening: openingRow, rows, closing: { qty: qtyStr(qty), value: moneyStr(value) } };
}

// ───────────────────────────── Stock adjustments (maker-checker) ─────────────────────────────

/** Movement type and loss account for a line, from the reason and the sign. */
function lineKind(reason: AdjustmentInput["reason"], gain: boolean): { type: StockMovementType; account: "OTHER_INCOME" | "STOCK_LOSS" | "STOCK_DAMAGE" } {
  if (gain) return { type: reason === "PHYSICAL_COUNT" ? "COUNT_GAIN" : "ADJUSTMENT_IN", account: "OTHER_INCOME" };
  if (reason === "DAMAGE" || reason === "EXPIRY") return { type: "DAMAGE", account: "STOCK_DAMAGE" };
  return { type: reason === "PHYSICAL_COUNT" ? "COUNT_LOSS" : "ADJUSTMENT_OUT", account: "STOCK_LOSS" };
}

async function checkProducts(db: Tx | typeof prisma, v: AdjustmentInput) {
  const products = await db.product.findMany({ where: { id: { in: v.items.map((i) => i.productId) } }, include: { unit: true } });
  v.items.forEach((it, n) => {
    const p = products.find((x) => x.id === it.productId);
    if (!p) throw new AppError("VALIDATION_ERROR", `Line ${n + 1}: product not found`, { fieldErrors: { [`items.${n}.productId`]: ["Product not found"] } });
    if (!p.unit.allowDecimal && !dec(it.qty).isInteger()) {
      throw new AppError("VALIDATION_ERROR", `${p.name}: ${p.unit.name} must be a whole number`, { fieldErrors: { [`items.${n}.qty`]: ["Whole numbers only"] } });
    }
  });
}

function itemRows(v: AdjustmentInput) {
  return v.items.map((i) => ({ productId: i.productId, qty: i.qty, unitCost: dec(i.qty).gt(0) ? i.unitCost : null, note: i.note }));
}

export async function createAdjustment(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(adjustmentSchema, raw);
  assertNotFuture(v.date);
  await checkProducts(prisma, v);
  const wh = await defaultWarehouse();
  return withTx(async (tx) => {
    const a = await tx.stockAdjustment.create({
      data: { adjustmentNo: draftNo(), date: isoToDbDate(v.date), warehouseId: wh.id, reason: v.reason, note: v.note, createdById: actor.user.id, items: { create: itemRows(v) } },
    });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "StockAdjustment", entityId: a.id, after: v, ...meta });
    return a;
  });
}

async function lockAdjustment(tx: Tx, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "stock_adjustments" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw notFound("Stock adjustment");
  return tx.stockAdjustment.findUniqueOrThrow({ where: { id }, include: { items: true } });
}

/** An adjustment generated by a stock count is changed only through its count sheet. */
async function assertNotFromCount(tx: Tx, id: string) {
  if (await tx.stockCount.count({ where: { adjustmentId: id } })) throw rule("This adjustment was generated by a stock count. Revise the count sheet instead.", { code: "ADJUSTMENT_FROM_COUNT" });
}

const pendingOf = (db: Tx | typeof prisma, id: string) =>
  db.approvalRequest.findFirst({ where: { type: "STOCK_ADJUSTMENT", entity: "StockAdjustment", entityId: id, status: "PENDING" } });

export async function updateAdjustment(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(adjustmentSchema, raw);
  assertNotFuture(v.date);
  await checkProducts(prisma, v);
  return withTx(async (tx) => {
    const a = await lockAdjustment(tx, id);
    if (a.status !== "DRAFT") throw rule("Only draft adjustments can be edited");
    await assertNotFromCount(tx, id);
    if (a.createdById !== actor.user.id && !can(actor, "stock", "EDIT")) throw forbidden();
    // Editing withdraws a pending request: the approver must see what will actually post.
    await tx.approvalRequest.updateMany({ where: { entity: "StockAdjustment", entityId: id, status: "PENDING" }, data: { status: "CANCELLED", decisionNote: "Withdrawn: the adjustment was edited" } });
    await tx.stockAdjustmentItem.deleteMany({ where: { adjustmentId: id } });
    const after = await tx.stockAdjustment.update({ where: { id }, data: { date: isoToDbDate(v.date), reason: v.reason, note: v.note, items: { create: itemRows(v) } } });
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "StockAdjustment", entityId: id, before: a, after: v, ...meta });
    return after;
  });
}

export async function deleteAdjustment(actor: AuthContext, id: string, meta: Meta) {
  return withTx(async (tx) => {
    const a = await lockAdjustment(tx, id);
    if (a.status !== "DRAFT") throw rule("Posted adjustments are never deleted");
    await assertNotFromCount(tx, id);
    if (a.createdById !== actor.user.id && !can(actor, "stock", "DELETE")) throw forbidden();
    await tx.approvalRequest.updateMany({ where: { entity: "StockAdjustment", entityId: id, status: "PENDING" }, data: { status: "CANCELLED", decisionNote: "Draft deleted" } });
    await tx.stockAdjustment.delete({ where: { id } });
    await audit(tx, { userId: actor.user.id, action: "DELETE", entity: "StockAdjustment", entityId: id, before: a, ...meta });
    return { id };
  });
}

/**
 * Maker submits: an approval request goes to the checkers. Nothing posts yet.
 * A back-dated adjustment is refused here already (and audited), so it never reaches a checker;
 * `useTodayDate` re-dates the draft to today first.
 */
export async function submitAdjustment(actor: AuthContext, id: string, meta: Meta, raw?: unknown) {
  const opts = parseInput(redateSchema, raw ?? {});
  const a = await prisma.stockAdjustment.findUnique({ where: { id }, include: { items: { include: { product: { select: { name: true } } } } } });
  if (!a) throw notFound("Stock adjustment");
  if (a.status !== "DRAFT") throw rule(`This adjustment is already ${a.status.toLowerCase()}`);
  const draftDate = dbDateToISO(a.date);
  const dateISO = opts.useTodayDate ? todayISO() : draftDate;
  assertNotFuture(dateISO);
  await withBackdatingAudit(actor, { entity: "StockAdjustment", entityId: id }, meta, () =>
    assertNotBackdated(prisma, { warehouseId: a.warehouseId, productIds: a.items.map((i) => i.productId), date: dateISO, label: "This stock adjustment" }));
  if (dateISO !== draftDate) {
    if (a.createdById !== actor.user.id && !can(actor, "stock", "EDIT")) throw forbidden();
    await withTx(async (tx) => {
      await tx.stockAdjustment.update({ where: { id }, data: { date: isoToDbDate(dateISO) } });
      await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "StockAdjustment", entityId: id, before: { date: draftDate }, after: { date: dateISO, why: "Re-dated to today: back-dated stock entries are not allowed" }, ...meta });
    });
  }
  const gains = a.items.filter((i) => i.qty.gt(0)).length;
  const reason = `${ADJUSTMENT_REASONS[a.reason]} adjustment dated ${dateISO}: ${a.items.length} product(s)` +
    `${gains ? `, ${gains} added` : ""}${a.items.length - gains ? `, ${a.items.length - gains} removed` : ""}`;
  const req = await requestApproval(actor, {
    type: "STOCK_ADJUSTMENT", entity: "StockAdjustment", entityId: id, reason,
    payload: { date: dateISO, lines: a.items.map((i) => ({ product: i.product.name, qty: i.qty.toString() })) },
  }, meta);
  return { id, status: "PENDING_APPROVAL" as const, approvalId: req.id };
}

/**
 * Checker decides. Approval posts the adjustment in the same transaction as the decision, so an
 * approved adjustment is always posted and a failed posting leaves the request pending.
 */
export async function decideAdjustment(actor: AuthContext, id: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  let crossings: StockCrossing[] = [];
  // Stock may have moved after the adjustment's date while it waited: then approval is refused (and audited).
  const result = await withBackdatingAudit(actor, { entity: "StockAdjustment", entityId: id }, meta, () => withTx(async (tx) => {
    const a = await lockAdjustment(tx, id);
    const req = await pendingOf(tx, id);
    if (!req) throw rule("This adjustment has no pending approval request. Submit it first.");
    await tx.$queryRaw`SELECT "id" FROM "approval_requests" WHERE "id" = ${req.id} FOR UPDATE`;
    if (a.status !== "DRAFT") throw rule(`This adjustment is already ${a.status.toLowerCase()}`);
    if (a.createdById === actor.user.id || req.requestedById === actor.user.id) throw forbidden("You cannot approve or reject your own stock adjustment");
    if (!can(actor, "approvals", "APPROVE")) throw forbidden();
    // A physical count (plan §1.8, §4): the approver also needs stock:APPROVE and must not be the counter.
    const count = await tx.stockCount.findUnique({ where: { adjustmentId: id } });
    if (count) {
      if (!can(actor, "stock", "APPROVE")) throw forbidden("Approving a stock count needs the stock approve permission");
      if (count.createdById === actor.user.id) throw forbidden("You counted this stock, so another user must approve it");
    }
    if (decision === "REJECTED" && !note?.trim()) throw new AppError("VALIDATION_ERROR", "Give a reason for the rejection", { fieldErrors: { note: ["Required when rejecting"] } });

    let posted: { adjustmentNo: string } | null = null;
    if (decision === "APPROVED") {
      const r = await postAdjustment(tx, actor, a);
      posted = { adjustmentNo: r.adjustmentNo };
      crossings = r.plans.flatMap(stockCrossings);
      if (count) {
        const countNo = await nextDocNumber(tx, "STOCK_COUNT", dbDateToISO(count.date));
        await tx.stockCount.update({ where: { id: count.id }, data: { countNo, status: "POSTED", approvedById: actor.user.id, date: a.date } });
        await audit(tx, { userId: actor.user.id, action: "APPROVE", entity: "StockCount", entityId: count.id, after: { countNo, adjustmentNo: r.adjustmentNo }, ...meta });
      }
    }

    await tx.approvalRequest.update({ where: { id: req.id }, data: { status: decision, decidedById: actor.user.id, decidedAt: new Date(), decisionNote: note?.trim() || null } });
    await audit(tx, { userId: actor.user.id, action: decision === "APPROVED" ? "APPROVE" : "REJECT", entity: "StockAdjustment", entityId: id, after: { decision, note, ...(posted ?? {}) }, ...meta });
    await tx.notification.create({
      data: {
        userId: req.requestedById, type: "APPROVAL_DECIDED",
        title: `${APPROVAL_LABELS.STOCK_ADJUSTMENT} ${decision === "APPROVED" ? `approved and posted (${posted!.adjustmentNo})` : "rejected"}`,
        body: note?.trim() || req.reason, link: `/stock/adjustments/${id}`,
      },
    });
    return { id, status: decision === "APPROVED" ? ("POSTED" as const) : ("REJECTED" as const), adjustmentNo: posted?.adjustmentNo ?? null };
  }));
  await notifyLowStock(crossings, { entity: "StockAdjustment", id }).catch(() => 0); // after commit; a failed notification never undoes the posting
  return result;
}

async function postAdjustment(tx: Tx, actor: AuthContext, a: Awaited<ReturnType<typeof lockAdjustment>>) {
  const dateISO = dbDateToISO(a.date);
  assertNotFuture(dateISO);
  await assertNotBackdated(tx, { warehouseId: a.warehouseId, productIds: a.items.map((i) => i.productId), date: dateISO, label: "This stock adjustment" });
  const adjustmentNo = await nextDocNumber(tx, "STOCK_ADJUSTMENT", dateISO);
  const reason = a.reason as AdjustmentInput["reason"];

  // Group lines by movement type: the stock engine plans one type at a time.
  const groups = new Map<StockMovementType, { lines: StockLineInput[]; account: string }>();
  for (const i of a.items) {
    const gain = i.qty.gt(0);
    const k = lineKind(reason, gain);
    const g = groups.get(k.type) ?? { lines: [], account: k.account };
    g.lines.push({ productId: i.productId, qty: i.qty.toString(), value: gain ? moneyStr(dec(i.qty.toString()).times(dec(i.unitCost!.toString()))) : undefined, sourceLineId: i.id });
    groups.set(k.type, g);
  }
  const plans: StockPlan[] = [];
  const jl: JournalLineInput[] = [];
  for (const [type, g] of groups) {
    const plan = await planStock(tx, {
      warehouseId: a.warehouseId, date: dateISO, type, sourceType: "STOCK_ADJUSTMENT", sourceId: a.id, userId: actor.user.id,
      lines: g.lines, label: "This stock adjustment",
    });
    plans.push(plan);
    const amt = plan.totalValue;
    if (amt.gt(0)) jl.push({ account: { key: "INVENTORY" }, debit: amt, memo: `${type} ${adjustmentNo}` }, { account: { key: g.account as "OTHER_INCOME" }, credit: amt, memo: ADJUSTMENT_REASONS[reason] });
    if (amt.lt(0)) jl.push({ account: { key: g.account as "STOCK_LOSS" }, debit: amt.abs(), memo: ADJUSTMENT_REASONS[reason] }, { account: { key: "INVENTORY" }, credit: amt.abs(), memo: `${type} ${adjustmentNo}` });
  }
  const je = jl.length
    ? await postJournal(tx, { date: dateISO, source: "STOCK_ADJUSTMENT", sourceId: a.id, narration: `Stock adjustment ${adjustmentNo} (${ADJUSTMENT_REASONS[reason]})${a.note ? `: ${a.note}` : ""}`, userId: actor.user.id, lines: jl })
    : null;
  for (const plan of plans) await applyStock(tx, plan, je?.id ?? null);
  // Record the cost actually used for removed stock.
  for (const plan of plans) for (const m of plan.movements) {
    if (m.qty.lt(0) && m.sourceLineId) await tx.stockAdjustmentItem.update({ where: { id: m.sourceLineId }, data: { unitCost: costStr(m.unitCost) } });
  }
  await tx.stockAdjustment.update({ where: { id: a.id }, data: { adjustmentNo, status: "POSTED", approvedById: actor.user.id, approvedAt: new Date(), journalEntryId: je?.id ?? null } });
  return { adjustmentNo, plans };
}

export async function listAdjustments(q: ListQuery & { status?: string; reason?: string }) {
  const where: Prisma.StockAdjustmentWhereInput = {
    ...(q.status ? { status: q.status as never } : {}),
    ...(q.reason ? { reason: q.reason as never } : {}),
    ...(q.search ? { OR: [{ adjustmentNo: { contains: q.search, mode: "insensitive" } }, { note: { contains: q.search, mode: "insensitive" } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.stockAdjustment.findMany({ where, include: { _count: { select: { items: true } } }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.stockAdjustment.count({ where }),
  ]);
  const ids = rows.map((r) => r.id);
  const [users, pend, values] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: [...new Set(rows.flatMap((r) => [r.createdById, r.approvedById].filter(Boolean) as string[]))] } }, select: { id: true, fullName: true } }),
    prisma.approvalRequest.findMany({ where: { entity: "StockAdjustment", entityId: { in: ids }, status: "PENDING" }, select: { entityId: true } }),
    prisma.stockMovement.groupBy({ by: ["sourceId"], where: { sourceType: "STOCK_ADJUSTMENT", sourceId: { in: ids } }, _sum: { totalCost: true } }),
  ]);
  const name = new Map(users.map((u) => [u.id, u.fullName]));
  const pending = new Set(pend.map((p) => p.entityId));
  const value = new Map(values.map((v) => [v.sourceId, v._sum.totalCost?.toString() ?? "0"]));
  return {
    rows: rows.map((r) => ({
      ...r, isDraft: isDraftNo(r.adjustmentNo), createdBy: name.get(r.createdById) ?? "", approvedBy: r.approvedById ? name.get(r.approvedById) ?? "" : null,
      pendingApproval: pending.has(r.id), netValue: value.has(r.id) ? moneyStr(value.get(r.id)!) : null, lines: r._count.items,
    })),
    total,
  };
}

export async function getAdjustment(id: string) {
  const a = await prisma.stockAdjustment.findUnique({
    where: { id },
    include: {
      items: { include: { product: { select: { id: true, code: true, name: true, unit: { select: { shortName: true, allowDecimal: true } }, inventory: { select: { qtyOnHand: true, avgCost: true } } } } } },
      journalEntry: { select: { id: true, entryNo: true } },
    },
  });
  if (!a) throw notFound("Stock adjustment");
  const [users, approvals, moves, fromCount] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: [a.createdById, a.approvedById].filter(Boolean) as string[] } }, select: { id: true, fullName: true } }),
    prisma.approvalRequest.findMany({ where: { entity: "StockAdjustment", entityId: id }, orderBy: { createdAt: "desc" }, include: { requestedBy: { select: { fullName: true } }, decidedBy: { select: { fullName: true } } } }),
    prisma.stockMovement.findMany({ where: { sourceType: "STOCK_ADJUSTMENT", sourceId: id }, select: { sourceLineId: true, totalCost: true } }),
    prisma.stockCount.findUnique({ where: { adjustmentId: id }, select: { id: true, countNo: true, createdById: true } }),
  ]);
  const name = new Map(users.map((u) => [u.id, u.fullName]));
  const valueBy = new Map(moves.map((m) => [m.sourceLineId, m.totalCost.toString()]));
  return {
    ...a,
    isDraft: isDraftNo(a.adjustmentNo),
    fromCount,
    createdBy: name.get(a.createdById) ?? "",
    approvedBy: a.approvedById ? name.get(a.approvedById) ?? "" : null,
    pending: approvals.find((r) => r.status === "PENDING") ?? null,
    approvals,
    items: a.items.map((i) => ({ ...i, value: valueBy.has(i.id) ? moneyStr(valueBy.get(i.id)!) : i.unitCost ? moneyStr(dec(i.qty.toString()).times(dec(i.unitCost.toString()))) : null })),
    netValue: moves.length ? moneyStr(moves.reduce((s, m) => s.plus(dec(m.totalCost.toString())), new D(0))) : null,
  };
}
