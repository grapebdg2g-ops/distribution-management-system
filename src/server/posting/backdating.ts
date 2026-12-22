import "server-only";
import { prisma, type Db } from "../db";
import { AppError, rule } from "../errors";
import { audit } from "../audit";
import { loggable } from "../log";
import type { AuthContext } from "../auth/session";
import { isoToDbDate, dbDateToISO, isoToDMY, todayISO } from "@/lib/dates";

/**
 * Back-dated stock documents: Option A, approved by the owner on 15-12-2026 (docs/BACKDATED_COSTING.md).
 *
 * Weighted average cost is calculated in posting order. Inserting a movement before movements that are
 * already posted would leave their costs (and COGS) wrong, and could make past quantities negative.
 * So a stock document is refused when ANY movement of one of its products, in that warehouse, is dated
 * after the document's date. The user posts it with today's date instead.
 *
 * Consequence: every stock movement is dated on or after all earlier movements of the same product.
 * Then a product's quantity on the document's date and on every later date equals its quantity after
 * posting, so the engine's normal "not enough stock" check also guarantees that stock is never negative
 * on ANY date (rule 2 of Option A).
 */

export const BACKDATED_STOCK_REJECTED = "BACKDATED_STOCK_REJECTED";

export type LaterMovement = { productId: string; name: string; latest: string };

/** Products with a movement dated after `dateISO` (empty = the date is allowed). */
export async function laterMovements(db: Db, warehouseId: string, productIds: string[], dateISO: string): Promise<LaterMovement[]> {
  const ids = [...new Set(productIds)];
  if (!ids.length) return [];
  const rows = await db.stockMovement.groupBy({
    by: ["productId"],
    where: { warehouseId, productId: { in: ids }, movementDate: { gt: isoToDbDate(dateISO) } },
    _max: { movementDate: true },
  });
  if (!rows.length) return [];
  const names = new Map((await db.product.findMany({ where: { id: { in: rows.map((r) => r.productId) } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
  return rows
    .map((r) => ({ productId: r.productId, name: names.get(r.productId) ?? r.productId, latest: dbDateToISO(r._max.movementDate!) }))
    .sort((a, b) => (a.latest < b.latest ? 1 : a.latest > b.latest ? -1 : a.name.localeCompare(b.name)));
}

/** Throws BACKDATED_STOCK_REJECTED when the date is earlier than a later movement of these products. */
export async function assertNotBackdated(db: Db, args: { warehouseId: string; productIds: string[]; date: string; label?: string }) {
  const late = await laterMovements(db, args.warehouseId, args.productIds, args.date);
  if (!late.length) return;
  const today = todayISO();
  const names = late.slice(0, 3).map((l) => `${l.name} (last movement ${isoToDMY(l.latest)})`).join(", ");
  const more = late.length > 3 ? ` and ${late.length - 3} more` : "";
  throw rule(
    `${args.label ?? "This stock entry"} is dated ${isoToDMY(args.date)}, but stock of ${names}${more} has already moved after that date. ` +
      `Back-dated stock entries are not allowed because they would make the cost of later movements wrong. Enter it with today's date (${isoToDMY(today)}) instead.`,
    { code: BACKDATED_STOCK_REJECTED, date: args.date, today, products: late },
  );
}

export function isBackdatedRejection(e: unknown): e is AppError {
  return e instanceof AppError && (e.details as { code?: string } | undefined)?.code === BACKDATED_STOCK_REJECTED;
}

/**
 * Run a posting and, if it is refused as back-dated, record the refusal and its reason in the audit
 * log. The audit is written outside the (rolled-back) posting transaction so it is kept.
 */
export async function withBackdatingAudit<T>(actor: AuthContext, target: { entity: string; entityId: string }, meta: { ip?: string | null; requestId?: string | null }, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (isBackdatedRejection(e)) {
      const d = e.details as { date: string; products: LaterMovement[] };
      await audit(prisma, {
        userId: actor.user.id, action: "REJECT_BACKDATED", entity: target.entity, entityId: target.entityId,
        after: { reason: e.message, date: d.date, products: d.products }, ...meta,
      }).catch((err) => console.error("Could not audit a back-dated rejection", loggable(err)));
    }
    throw e;
  }
}
