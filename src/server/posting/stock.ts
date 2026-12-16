import "server-only";
import type { Tx, Db } from "../db";
import { AppError, rule } from "../errors";
import { D, cost, costStr, dec, money, moneyStr, qty as roundQty, qtyStr, type Dec, type DecimalInput } from "@/lib/money";
import { isValidISODate, isoToDbDate } from "@/lib/dates";
import type { StockMovementType } from "@/generated/prisma/enums";
import { assertNotBackdated } from "./backdating";
import { assertPeriodOpen } from "./period";

/**
 * Perpetual inventory with Weighted Average Cost (WAC).
 *
 * The ONLY code that writes `stock_movements` and `inventory`.
 *
 * Invariants kept here:
 *  - book value of a product = Σ stock_movements.totalCost (exact paisa); the Inventory GL account receives
 *    exactly the same amounts, so GL and stock ledger always agree.
 *  - inventory.avgCost = book value / qty after every movement (4 dp), and an outbound movement that
 *    empties the stock takes the whole remaining value, so no rounding residue is left behind.
 *  - no movement is dated before a later movement of the same product (back-dating rule, see
 *    ./backdating.ts), so the quantity checked here is also the quantity on every later date.
 *  - quantity can never go below zero: there is no override for any user or document (owner's decision
 *    of 15-12-2026), and PostgreSQL CHECK constraints refuse it even for direct SQL.
 *
 * Usage (inside one transaction, together with the document and its journal):
 *   const plan = await planStock(tx, input);       // locks rows, validates, computes values
 *   const je = await postJournal(tx, { …amounts from plan… });
 *   await applyStock(tx, plan, je.id);             // writes movements + inventory
 */

export interface StockLineInput {
  productId: string;
  /** Signed quantity: + received, − issued. */
  qty: DecimalInput;
  /** Inbound: total value received (required). Outbound: optional value to remove instead of qty × average cost. */
  value?: DecimalInput;
  sourceLineId?: string | null;
  /** For reversals: the movement being reversed. */
  reversalOfId?: string | null;
}

export interface StockInput {
  warehouseId: string;
  date: string; // YYYY-MM-DD
  type: StockMovementType;
  sourceType: string;
  sourceId: string;
  userId: string;
  lines: StockLineInput[];
  /** How the document is named in a back-dating refusal, e.g. "Purchase PUR-0001". */
  label?: string;
}

export interface PlannedMovement {
  productId: string;
  productName: string;
  qty: Dec;
  unitCost: Dec;
  totalCost: Dec; // signed money
  qtyAfter: Dec;
  avgCostAfter: Dec;
  sourceLineId: string | null;
  reversalOfId: string | null;
}

export interface StockPlan {
  input: StockInput;
  movements: PlannedMovement[];
  /** Final state per product after all lines. */
  finals: Map<string, { qty: Dec; avgCost: Dec }>;
  /** Σ totalCost (signed): the amount to debit (+) or credit (−) to Inventory. */
  totalValue: Dec;
}

type ProductInfo = { id: string; name: string; allowDecimal: boolean; status: string };

async function productInfo(db: Db, ids: string[]): Promise<Map<string, ProductInfo>> {
  const rows = await db.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, status: true, unit: { select: { allowDecimal: true } } } });
  return new Map(rows.map((p) => [p.id, { id: p.id, name: p.name, status: p.status, allowDecimal: p.unit.allowDecimal }]));
}

/**
 * Value and unit cost of taking `out` units out of stock at WAC, exactly as posting does it: qty × avg
 * rounded to paisa, or everything that is left when the stock goes to zero (no rounding residue).
 * Used by posting and by previews (e.g. the below-cost check on a draft) so both give the same figure.
 */
export function outCost(out: Dec, s: { qty: Dec; avg: Dec; value: Dec }) {
  const value = s.qty.minus(out).isZero() ? s.value : money(out.times(s.avg));
  return { value, unitCost: out.gt(0) ? cost(value.div(out)) : s.avg };
}

/** Quantity, WAC and movement value per product (no locks): for previews of a stock-out. */
export async function stockState(db: Db, warehouseId: string, productIds: string[]) {
  const ids = [...new Set(productIds)];
  const [rows, values] = await Promise.all([
    db.inventory.findMany({ where: { warehouseId, productId: { in: ids } } }),
    db.$queryRaw<{ productId: string; value: string }[]>`
      SELECT "productId", COALESCE(SUM("totalCost"), 0)::text AS value FROM "stock_movements"
      WHERE "warehouseId" = ${warehouseId} AND "productId" = ANY(${ids}::text[]) GROUP BY "productId"`,
  ]);
  const valueBy = new Map(values.map((v) => [v.productId, dec(v.value)]));
  return new Map(rows.map((r) => [r.productId, { qty: dec(r.qtyOnHand.toString()), avg: dec(r.avgCost.toString()), value: valueBy.get(r.productId) ?? new D(0) }]));
}

/** Lock (creating if needed) the inventory rows of these products, in id order to avoid deadlocks. */
async function lockInventory(tx: Tx, warehouseId: string, productIds: string[]) {
  const ids = [...new Set(productIds)].sort();
  for (const id of ids) {
    await tx.$executeRaw`INSERT INTO "inventory" ("warehouseId", "productId", "qtyOnHand", "avgCost", "version", "updatedAt")
      VALUES (${warehouseId}, ${id}, 0, 0, 0, now()) ON CONFLICT ("warehouseId", "productId") DO NOTHING`;
  }
  const rows = await tx.$queryRaw<{ productId: string; qtyOnHand: string; avgCost: string }[]>`
    SELECT "productId", "qtyOnHand"::text, "avgCost"::text FROM "inventory"
    WHERE "warehouseId" = ${warehouseId} AND "productId" = ANY(${ids}::text[])
    ORDER BY "productId" FOR UPDATE`;
  const values = await tx.$queryRaw<{ productId: string; value: string }[]>`
    SELECT "productId", COALESCE(SUM("totalCost"), 0)::text AS value FROM "stock_movements"
    WHERE "warehouseId" = ${warehouseId} AND "productId" = ANY(${ids}::text[]) GROUP BY "productId"`;
  const valueBy = new Map(values.map((v) => [v.productId, dec(v.value)]));
  return new Map(rows.map((r) => [r.productId, { qty: dec(r.qtyOnHand), avg: dec(r.avgCost), value: valueBy.get(r.productId) ?? new D(0) }]));
}

export async function planStock(tx: Tx, input: StockInput): Promise<StockPlan> {
  if (!isValidISODate(input.date)) throw new AppError("VALIDATION_ERROR", "Invalid stock date");
  if (!input.lines.length) throw new AppError("VALIDATION_ERROR", "At least one product line is required");
  const wh = await tx.warehouse.findUnique({ where: { id: input.warehouseId } });
  if (!wh || wh.status !== "ACTIVE") throw rule("The warehouse is not active");

  const ids = input.lines.map((l) => l.productId);
  const products = await productInfo(tx, ids);
  const state = await lockInventory(tx, input.warehouseId, ids);
  // Period lock (D2): a stock document can never be dated on or before the lock date (the database refuses it too).
  await assertPeriodOpen(tx, input.date);
  // Checked under the inventory row locks, so no later-dated movement can slip in concurrently.
  await assertNotBackdated(tx, { warehouseId: input.warehouseId, productIds: ids, date: input.date, label: input.label });

  const movements: PlannedMovement[] = input.lines.map((l, i) => {
    const p = products.get(l.productId);
    if (!p) throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: product not found`);
    const q = roundQty(dec(l.qty));
    if (q.isZero()) throw new AppError("VALIDATION_ERROR", `Line ${i + 1} (${p.name}): quantity cannot be zero`);
    if (!p.allowDecimal && !q.isInteger()) throw new AppError("VALIDATION_ERROR", `Line ${i + 1} (${p.name}): this unit does not allow fractional quantities`);
    const s = state.get(l.productId)!;

    let unitCost: Dec;
    let total: Dec; // signed
    if (q.gt(0)) {
      if (l.value === undefined || l.value === null) throw new AppError("INTERNAL", "Inbound stock requires a value");
      const v = money(dec(l.value));
      if (v.lt(0)) throw new AppError("VALIDATION_ERROR", `Line ${i + 1} (${p.name}): value cannot be negative`);
      unitCost = cost(v.div(q));
      total = v;
      const newQty = s.qty.plus(q);
      const newValue = s.value.plus(v);
      s.avg = newQty.gt(0) ? cost(newValue.div(newQty)) : unitCost;
      s.qty = newQty;
      s.value = newValue;
    } else {
      const out = q.abs();
      const newQty = s.qty.minus(out);
      if (newQty.lt(0)) {
        throw rule(`Not enough stock for ${p.name}: available ${s.qty.toFixed(3).replace(/\.?0+$/, "")}, required ${out.toFixed(3).replace(/\.?0+$/, "")}`, {
          code: "INSUFFICIENT_STOCK", productId: p.id, available: qtyStr(s.qty), required: qtyStr(out),
        });
      }
      let outValue: Dec;
      if (l.value !== undefined && l.value !== null && !newQty.isZero()) {
        outValue = money(dec(l.value));
        if (newQty.gt(0) && s.value.minus(outValue).lt(0)) outValue = outCost(out, s).value;
      } else {
        outValue = outCost(out, s).value;
      }
      if (outValue.lt(0)) outValue = new D(0);
      unitCost = cost(outValue.div(out));
      total = outValue.negated();
      s.value = s.value.minus(outValue);
      s.qty = newQty;
      if (newQty.gt(0)) s.avg = cost(s.value.div(newQty));
    }
    return {
      productId: p.id, productName: p.name, qty: q, unitCost, totalCost: total,
      qtyAfter: s.qty, avgCostAfter: s.avg, sourceLineId: l.sourceLineId ?? null, reversalOfId: l.reversalOfId ?? null,
    };
  });

  const finals = new Map([...state.entries()].map(([id, s]) => [id, { qty: s.qty, avgCost: s.avg }]));
  const totalValue = movements.reduce((a, m) => a.plus(m.totalCost), new D(0));
  return { input, movements, finals, totalValue };
}

/** Write the planned movements and the resulting inventory state. */
export async function applyStock(tx: Tx, plan: StockPlan, journalEntryId: string | null) {
  const { input } = plan;
  const date = isoToDbDate(input.date);
  await tx.stockMovement.createMany({
    data: plan.movements.map((m) => ({
      warehouseId: input.warehouseId, productId: m.productId, movementDate: date, type: input.type,
      qty: qtyStr(m.qty), unitCost: costStr(m.unitCost), totalCost: moneyStr(m.totalCost),
      qtyAfter: qtyStr(m.qtyAfter), avgCostAfter: costStr(m.avgCostAfter),
      sourceType: input.sourceType, sourceId: input.sourceId, sourceLineId: m.sourceLineId,
      journalEntryId, reversalOfId: m.reversalOfId, createdById: input.userId,
    })),
  });
  for (const [productId, f] of plan.finals) {
    await tx.inventory.update({
      where: { warehouseId_productId: { warehouseId: input.warehouseId, productId } },
      data: { qtyOnHand: qtyStr(f.qty), avgCost: costStr(f.avgCost), version: { increment: 1 } },
    });
  }
}

/**
 * True when no movement of these products was posted after the given source document's movements,
 * i.e. reversing it exactly cannot disturb later average costs.
 */
export async function isLatestForProducts(db: Db, sourceType: string, sourceId: string) {
  const mine = await db.stockMovement.findMany({ where: { sourceType, sourceId }, select: { productId: true, warehouseId: true, createdAt: true } });
  for (const m of mine) {
    const later = await db.stockMovement.count({ where: { productId: m.productId, warehouseId: m.warehouseId, createdAt: { gt: m.createdAt }, NOT: { sourceType, sourceId } } });
    if (later > 0) return false;
  }
  return true;
}

/** Plan the exact reversal of a document's movements (same quantities and values, opposite sign). */
export async function planStockReversal(tx: Tx, args: { sourceType: string; sourceId: string; date: string; userId: string; sourceTypeOfReversal: string; type?: StockMovementType }) {
  const orig = await tx.stockMovement.findMany({ where: { sourceType: args.sourceType, sourceId: args.sourceId, reversalOfId: null }, orderBy: { createdAt: "asc" } });
  if (!orig.length) throw rule("This document has no stock movements to reverse");
  const warehouseId = orig[0].warehouseId;
  const type = args.type ?? ((orig[0].qty.gt(0) ? "ADJUSTMENT_OUT" : "ADJUSTMENT_IN") as StockMovementType);
  return planStock(tx, {
    warehouseId, date: args.date, type, sourceType: args.sourceTypeOfReversal, sourceId: args.sourceId, userId: args.userId,
    lines: orig.map((m) => ({
      productId: m.productId, qty: dec(m.qty.toString()).negated(),
      value: dec(m.totalCost.toString()).abs(), sourceLineId: m.sourceLineId, reversalOfId: m.id,
    })),
  });
}
