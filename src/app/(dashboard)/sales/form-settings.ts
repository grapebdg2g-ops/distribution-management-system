import "server-only";
import type { AuthContext } from "@/server/auth/session";
import { getSettings } from "@/server/modules/settings/service";
import { canChangeRate } from "@/server/modules/sales/pricing";
import { prisma } from "@/server/db";
import type { SaleFormSettings } from "./sale-form";

export async function saleFormSettings(auth: AuthContext): Promise<SaleFormSettings> {
  const s = await getSettings();
  return {
    vatEnabled: s["vat.enabled"], maxItemDiscountPercent: String(s["discount.maxItemDiscountPercent"]),
    maxInvoiceDiscountPercent: String(s["discount.maxInvoiceDiscountPercent"]), roundOffLimit: String(s["sales.roundOffLimit"]),
    canChangeRate: await canChangeRate(prisma, auth),
  };
}
