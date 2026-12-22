import "server-only";
import { prisma } from "../../db";
import { getSettings } from "../settings/service";
import { notifyPermitted } from "../notifications/service";
import { queueLowStock, type LowStockAlert } from "../messaging/events";
import type { StockPlan } from "../../posting/stock";
import { dec, qtyStr } from "@/lib/money";

export type StockCrossing = { productId: string; before: string; after: string };

/** First "before" and last "after" quantity per product of a posted stock plan. */
export function stockCrossings(plan: StockPlan): StockCrossing[] {
  const m = new Map<string, StockCrossing>();
  for (const mv of plan.movements) {
    const before = mv.qtyAfter.minus(mv.qty);
    const cur = m.get(mv.productId);
    m.set(mv.productId, { productId: mv.productId, before: cur?.before ?? qtyStr(before), after: qtyStr(mv.qtyAfter) });
  }
  return [...m.values()];
}

/**
 * In-app low-stock notification (plan §1.8) when a posted document takes a product from above its
 * minimum stock to or below it. Sent after commit to users who can view stock; with `source` (the posted
 * document) also queued as SMS / e-mail when switched on (Phase 5 Step 7).
 */
export async function notifyLowStock(crossings: StockCrossing[], source?: { entity: string; id: string }) {
  if (!crossings.length) return 0;
  const s = await getSettings();
  if (!s["stock.lowStockAlerts"] || !s["notify.lowStock"]) return 0;
  const products = await prisma.product.findMany({ where: { id: { in: crossings.map((c) => c.productId) } }, select: { id: true, code: true, name: true, minStock: true, unit: { select: { shortName: true } } } });
  let sent = 0;
  const alerts: LowStockAlert[] = [];
  for (const c of crossings) {
    const p = products.find((x) => x.id === c.productId);
    if (!p) continue;
    const min = dec(p.minStock.toString());
    if (min.lte(0) || !dec(c.before).gt(min) || dec(c.after).gt(min)) continue;
    const n = (v: string) => dec(v).toString();
    await notifyPermitted(prisma, "stock", "VIEW", {
      type: "LOW_STOCK", title: `Low stock: ${p.name}`,
      body: `${n(c.after)} ${p.unit.shortName} left (minimum ${n(p.minStock.toString())}).`,
      link: `/stock?search=${encodeURIComponent(p.code)}`,
    });
    sent += 1;
    alerts.push({ productId: p.id, code: p.code, name: p.name, qty: n(c.after), minStock: n(p.minStock.toString()), unit: p.unit.shortName });
  }
  // Phase 5 Step 7: SMS (log-only) / e-mail to the same staff, when switched on; never fails the caller.
  if (source) await queueLowStock(source, alerts);
  return sent;
}
