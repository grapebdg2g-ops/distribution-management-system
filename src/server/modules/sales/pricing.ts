import "server-only";
import type { Db } from "../../db";
import { AppError } from "../../errors";
import { can, type AuthContext } from "../../auth/session";
import { getSettings } from "../settings/service";
import { dec, type Dec } from "@/lib/money";
import { isoToDbDate } from "@/lib/dates";

export type Channel = "WHOLESALE" | "RETAIL";
export type ResolvedPrice = { price: Dec; source: "SPECIAL" | Channel };

/**
 * Price resolution (WORKFLOWS §5.1, PHASE3_PLAN §2.1): the customer's special price valid on the date,
 * otherwise the tier price for the channel.
 */
export async function resolvePrices(db: Db, a: { customerId: string; channel: Channel; date: string; productIds: string[] }) {
  const ids = [...new Set(a.productIds)];
  const out = new Map<string, ResolvedPrice>();
  if (!ids.length) return out;
  const products = await db.product.findMany({ where: { id: { in: ids } }, select: { id: true, wholesalePrice: true, retailPrice: true } });
  for (const p of products) out.set(p.id, { price: dec((a.channel === "WHOLESALE" ? p.wholesalePrice : p.retailPrice).toString()), source: a.channel });
  if ((await getSettings(db))["pricing.specialDealerPricing"]) {
    const d = isoToDbDate(a.date);
    const special = await db.customerProductPrice.findMany({
      where: {
        customerId: a.customerId, productId: { in: ids },
        AND: [{ OR: [{ validFrom: null }, { validFrom: { lte: d } }] }, { OR: [{ validTo: null }, { validTo: { gte: d } }] }],
      },
    });
    for (const s of special) out.set(s.productId, { price: dec(s.price.toString()), source: "SPECIAL" });
  }
  return out;
}

/** The channel follows the customer: wholesale and retail customers are fixed; "both" may choose. */
export function channelFor(customer: { type: string; defaultTier: string }, requested?: string | null): Channel {
  if (customer.type === "WHOLESALE") return "WHOLESALE";
  if (customer.type === "RETAIL") return "RETAIL";
  return requested === "WHOLESALE" || requested === "RETAIL" ? requested : (customer.defaultTier as Channel);
}

/** Decision Q1: only users holding sales:APPROVE may change a rate (and only while the setting allows edits). */
export async function canChangeRate(db: Db, auth: AuthContext) {
  return can(auth, "sales", "APPROVE") && (await getSettings(db))["pricing.allowPriceEdit"];
}

/** Does this user (by id) hold module:action right now? Super Admin holds everything. */
export async function userHolds(db: Db, userId: string, module: string, action: string) {
  const u = await db.user.findUnique({ where: { id: userId }, select: { status: true, role: { select: { code: true, permissions: { select: { permission: { select: { module: true, action: true } } } } } } } });
  if (!u || u.status !== "ACTIVE") return false;
  if (u.role.code === "SUPER_ADMIN") return true;
  return u.role.permissions.some((rp) => rp.permission.module === module && rp.permission.action === action);
}

export function rateChangeRefused(line: number, productName: string) {
  return new AppError("BUSINESS_RULE", `Line ${line} (${productName}): only a user with the sales approve permission can change the rate from the list price`, {
    code: "RATE_CHANGE_NOT_ALLOWED", fieldErrors: { [`items.${line - 1}.rate`]: ["You cannot change the rate"] },
  });
}
