import "server-only";
import type { Db } from "../db";
import { AppError } from "../errors";
import type { JournalSource } from "@/generated/prisma/enums";

/** System account keys seeded in the Chart of Accounts (see docs/DATABASE.md §4). */
export const SYSTEM_ACCOUNTS = [
  "CASH", "AR", "SR_RECEIVABLE", "INVENTORY", "VAT_INPUT", "AP", "VAT_OUTPUT", "COMMISSION_PAYABLE",
  "CAPITAL", "DRAWINGS", "RETAINED_EARNINGS", "OPENING_EQUITY", "SALES_WHOLESALE", "SALES_RETAIL",
  "SALES_RETURNS", "SALES_DISCOUNT", "DELIVERY_INCOME", "OTHER_INCOME", "COGS", "STOCK_LOSS", "STOCK_DAMAGE",
  "COMMISSION_EXPENSE", "ROUNDING",
] as const;
export type SystemAccountKey = (typeof SYSTEM_ACCOUNTS)[number];

/** Sub-ledger rules: postings to these control accounts must name the party. */
export const PARTY_REQUIRED: Partial<Record<SystemAccountKey, "customerId" | "supplierId" | "salesRepId">> = {
  AR: "customerId",
  AP: "supplierId",
  SR_RECEIVABLE: "salesRepId",
  COMMISSION_PAYABLE: "salesRepId",
};

/**
 * Inventory is a control account: only documents that move stock may post to it, and the database
 * refuses any entry whose Inventory lines differ from its linked stock movements (migration
 * 20261217000100). Manual journals, vouchers, expenses and payments can never touch it.
 */
export const INVENTORY_POSTING_SOURCES: readonly JournalSource[] = [
  "PURCHASE", "PURCHASE_RETURN", "STOCK_ADJUSTMENT", "OPENING_BALANCE", "SALE", "SALES_RETURN", "REVERSAL",
];

export async function systemAccount(db: Db, key: SystemAccountKey) {
  const acc = await db.chartOfAccount.findUnique({ where: { systemKey: key } });
  if (!acc) throw new AppError("INTERNAL", `System account ${key} is missing. Run the database seed.`);
  return acc;
}
