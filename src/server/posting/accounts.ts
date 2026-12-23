import "server-only";
import type { Db } from "../db";
import { AppError } from "../errors";
import type { JournalSource } from "@/generated/prisma/enums";

/** System account keys seeded in the Chart of Accounts (see docs/DATABASE.md §4). */
export const SYSTEM_ACCOUNTS = [
  "CASH", "AR", "SR_RECEIVABLE", "INVENTORY", "VAT_INPUT", "AP", "VAT_OUTPUT", "COMMISSION_PAYABLE",
  "CAPITAL", "DRAWINGS", "RETAINED_EARNINGS", "OPENING_EQUITY", "SALES_WHOLESALE", "SALES_RETAIL",
  "SALES_RETURNS", "SALES_DISCOUNT", "DELIVERY_INCOME", "OTHER_INCOME", "COGS", "STOCK_LOSS", "STOCK_DAMAGE",
  "COMMISSION_EXPENSE", "ROUNDING", "SR_SHORTAGE_WRITE_OFF", "SALARIES_EXPENSE", "PAYROLL_PAYABLE",
] as const;
export type SystemAccountKey = (typeof SYSTEM_ACCOUNTS)[number];

/** Sub-ledger rules: postings to these control accounts must name the party. */
export const PARTY_REQUIRED: Partial<Record<SystemAccountKey, "customerId" | "supplierId" | "salesRepId" | "employeeId">> = {
  AR: "customerId",
  AP: "supplierId",
  SR_RECEIVABLE: "salesRepId",
  COMMISSION_PAYABLE: "salesRepId",
  PAYROLL_PAYABLE: "employeeId", // Phase 5 Step 6 (docs/PHASE5_STEP6_PLAN.md §5.5)
};

/**
 * Inventory is a control account: only documents that move stock may post to it, and the database
 * refuses any entry whose Inventory lines differ from its linked stock movements (migration
 * 20261217000100). Manual journals, vouchers, expenses and payments can never touch it.
 */
export const INVENTORY_POSTING_SOURCES: readonly JournalSource[] = [
  "PURCHASE", "PURCHASE_RETURN", "STOCK_ADJUSTMENT", "OPENING_BALANCE", "SALE", "SALES_RETURN", "REVERSAL",
];

/**
 * Phase 5 (docs/PHASE5_PLAN.md M2, M3; D10): SR/DSR Receivable and Commission Payable are posted only by the SR/DSR
 * cash and commission documents (and reversals of them). The database refuses the same (migration 20261220000100).
 */
export const REP_ACCOUNT_SOURCES: Partial<Record<SystemAccountKey, readonly JournalSource[]>> = {
  SR_RECEIVABLE: ["SR_COLLECTION", "SR_DEPOSIT", "SR_WRITE_OFF", "COMMISSION_OFFSET", "REVERSAL"],
  COMMISSION_PAYABLE: ["COMMISSION", "COMMISSION_OFFSET", "COMMISSION_PAYMENT", "REVERSAL"],
};

/**
 * Phase 5 Step 6 (docs/PHASE5_STEP6_PLAN.md §5.5, §5.6): 2410 Salaries Payable (Payroll) is posted only by salary
 * sheets, salary payments and reversals of them, and every line of a salary journal names the employee. The database
 * refuses the same, and also refuses a reversal that is not recorded by its salary reversal document (migration
 * 20261220000900). 6100 Salaries & Wages stays open to other postings (S12).
 */
export const SALARY_SOURCES: readonly JournalSource[] = ["SALARY", "SALARY_PAYMENT"];
export const PAYROLL_PAYABLE_SOURCES: readonly JournalSource[] = [...SALARY_SOURCES, "REVERSAL"];

/** Phase 4 accounting documents (vouchers, expenses, other income). */
export const ACCOUNTING_DOC_SOURCES: readonly JournalSource[] = ["VOUCHER", "EXPENSE", "INCOME"];

/**
 * Accounts no Phase 4 accounting document may use (owner decisions D10, C3; also refused by the database,
 * migration 20261219000100): Inventory (control account), SR Receivable, Commission Payable and Payroll Payable (Phase 5),
 * Retained Earnings (year-end close only), COGS and Rounding (posted by sales and stock documents).
 */
export const NEVER_IN_ACCOUNTING_DOCS: readonly SystemAccountKey[] = [
  "INVENTORY", "SR_RECEIVABLE", "COMMISSION_PAYABLE", "PAYROLL_PAYABLE", "RETAINED_EARNINGS", "COGS", "ROUNDING",
];

/**
 * Accounts only a journal voucher may use (D9, D12, C3): customer / supplier control accounts (with the
 * party), Opening Balance Equity, and the sales revenue, returns and discount accounts.
 */
export const JOURNAL_VOUCHER_ONLY: readonly SystemAccountKey[] = [
  "AR", "AP", "OPENING_EQUITY", "SALES_WHOLESALE", "SALES_RETAIL", "SALES_RETURNS", "SALES_DISCOUNT",
];

export async function systemAccount(db: Db, key: SystemAccountKey) {
  const acc = await db.chartOfAccount.findUnique({ where: { systemKey: key } });
  if (!acc) throw new AppError("INTERNAL", `System account ${key} is missing. Run the database seed.`);
  return acc;
}
