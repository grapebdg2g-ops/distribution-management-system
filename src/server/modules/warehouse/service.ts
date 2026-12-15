import "server-only";
import { prisma, withTx } from "../../db";
import { AppError } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import { warehouseSchema } from "@/lib/validation/catalog";

type Meta = { ip?: string | null; requestId?: string | null };

/** Single-warehouse setup: the default warehouse receives and issues all stock. */
export async function defaultWarehouse() {
  const w = await prisma.warehouse.findFirst({ where: { isDefault: true } });
  if (!w) throw new AppError("INTERNAL", "Default warehouse missing. Run the database seed.");
  return w;
}

export async function warehouseSummary() {
  const w = await defaultWarehouse();
  const [agg] = await prisma.$queryRaw<{ products: bigint; units: string; value: string }[]>`
    SELECT COUNT(*) FILTER (WHERE "qtyOnHand" <> 0) AS products,
           COALESCE(SUM("qtyOnHand"), 0)::text AS units,
           (SELECT COALESCE(SUM("totalCost"), 0) FROM "stock_movements" WHERE "warehouseId" = ${w.id})::text AS value
    FROM "inventory" WHERE "warehouseId" = ${w.id}`;
  return { ...w, productsInStock: Number(agg.products), totalUnits: agg.units, stockValue: agg.value };
}

export async function updateWarehouse(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(warehouseSchema, raw);
  const before = await defaultWarehouse();
  return withTx(async (tx) => {
    const after = await tx.warehouse.update({ where: { id: before.id }, data: v });
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "Warehouse", entityId: before.id, before, after, ...meta });
    return after;
  });
}
