/**
 * Typed registry of configurable settings stored in `system_settings`.
 * Values are validated with Zod on write; defaults apply when no row exists.
 * `sensitive` settings additionally require the settings:APPROVE permission.
 * `adminOnly` settings also require the user's role to be Admin or Super Admin (owner's decision Q10):
 * a custom role holding settings:APPROVE cannot change them.
 */
import { z } from "zod";

const decimalStr = (max = 100) =>
  z
    .string()
    .trim()
    .regex(/^\d+(\.\d{1,2})?$/, "Enter a non-negative number with up to 2 decimals")
    .refine((v) => Number(v) <= max, `Must not exceed ${max}`);

const moneyStr = z.string().trim().regex(/^\d+(\.\d{1,2})?$/, "Enter a valid amount");

export type SettingGroup = "GENERAL" | "BUSINESS" | "NOTIFICATION";

interface SettingDef<T extends z.ZodTypeAny = z.ZodTypeAny> {
  group: SettingGroup;
  section: string;
  label: string;
  help?: string;
  schema: T;
  default: z.infer<T>;
  sensitive?: boolean;
  adminOnly?: boolean;
  input: "boolean" | "text" | "number" | "select";
  options?: { value: string; label: string }[];
  /** Shown read-only with this reason; the server refuses any change (Phase 5 Step 7, OD-22). */
  unavailable?: string;
}

const def = <T extends z.ZodTypeAny>(d: SettingDef<T>) => d;

export const SETTINGS = {
  // ---------------- General ----------------
  "general.numberFormat": def({
    group: "GENERAL", section: "Display", label: "Number format", input: "select",
    schema: z.enum(["international", "south_asian"]), default: "international",
    options: [{ value: "international", label: "1,234,567.00 (standard English)" }, { value: "south_asian", label: "12,34,567.00 (lakh/crore)" }],
  }),
  "general.dateFormat": def({
    group: "GENERAL", section: "Display", label: "Date format", input: "select",
    schema: z.enum(["DD-MM-YYYY"]), default: "DD-MM-YYYY", options: [{ value: "DD-MM-YYYY", label: "DD-MM-YYYY" }],
  }),
  "general.currency": def({
    group: "GENERAL", section: "Display", label: "Currency", input: "select",
    schema: z.enum(["BDT"]), default: "BDT", options: [{ value: "BDT", label: "Bangladeshi Taka (৳)" }],
  }),

  // ---------------- Pricing ----------------
  "pricing.allowPriceEdit": def({
    group: "BUSINESS", section: "Wholesale & Retail Pricing", label: "Allow editing the selling price on invoices", input: "boolean",
    schema: z.boolean(), default: true,
  }),
  // "pricing.belowCostRequiresApproval" was removed on 15-12-2026: selling below current WAC always needs an
  // independent PRICE_BELOW_COST approval, for every user (owner's decision Q1). A stored value is ignored.
  "pricing.specialDealerPricing": def({
    group: "BUSINESS", section: "Wholesale & Retail Pricing", label: "Enable special per-dealer prices", input: "boolean",
    schema: z.boolean(), default: true,
  }),

  // ---------------- Credit ----------------
  "credit.enforceLimit": def({
    group: "BUSINESS", section: "Credit Limit", label: "Enforce customer credit limits", input: "boolean",
    schema: z.boolean(), default: true, sensitive: true,
  }),
  "credit.defaultLimitWholesale": def({
    group: "BUSINESS", section: "Credit Limit", label: "Default credit limit — wholesale dealers (৳)", input: "number",
    schema: moneyStr, default: "0",
  }),
  "credit.defaultLimitRetail": def({
    group: "BUSINESS", section: "Credit Limit", label: "Default credit limit — retailers (৳)", input: "number",
    schema: moneyStr, default: "0",
  }),

  // ---------------- VAT ----------------
  "vat.enabled": def({
    group: "BUSINESS", section: "Tax / VAT", label: "VAT enabled", input: "boolean",
    help: "Business is not VAT-registered. Enable only if registration status changes.",
    schema: z.boolean(), default: false, sensitive: true,
  }),
  "vat.defaultRate": def({
    group: "BUSINESS", section: "Tax / VAT", label: "Default VAT rate (%)", input: "number",
    schema: decimalStr(100), default: "0", sensitive: true,
  }),
  "vat.pricesIncludeVat": def({
    group: "BUSINESS", section: "Tax / VAT", label: "Prices include VAT", input: "boolean",
    schema: z.boolean(), default: false, sensitive: true,
  }),
  "vat.inputVatClaimable": def({
    group: "BUSINESS", section: "Tax / VAT", label: "Purchase (input) VAT is claimable", input: "boolean",
    schema: z.boolean(), default: false, sensitive: true,
  }),
  "vat.binNumber": def({
    group: "BUSINESS", section: "Tax / VAT", label: "VAT BIN", input: "text",
    schema: z.string().trim().max(30), default: "", sensitive: true,
  }),

  // ---------------- Discounts ----------------
  "discount.maxItemDiscountPercent": def({
    group: "BUSINESS", section: "Discounts", label: "Maximum item discount (%)", input: "number",
    schema: decimalStr(100), default: "100",
  }),
  "discount.maxInvoiceDiscountPercent": def({
    group: "BUSINESS", section: "Discounts", label: "Maximum invoice discount (%)", input: "number",
    schema: decimalStr(100), default: "100",
  }),

  // ---------------- Sales ----------------
  "sales.roundOffLimit": def({
    group: "BUSINESS", section: "Sales", label: "Maximum invoice round-off (৳, plus or minus)", input: "number",
    help: "Between ৳0.00 and ৳10.00. Only an Admin or Super Admin can change it; every change is audited.",
    schema: z.string().trim().regex(/^\d{1,2}(\.\d{1,2})?$/, "Enter an amount with up to 2 decimals").refine((v) => Number(v) <= 10, "Must be between 0.00 and 10.00")
      .transform((v) => { const [i, f = ""] = v.split("."); return `${Number(i)}.${(f + "00").slice(0, 2)}`; }),
    default: "1.00", sensitive: true, adminOnly: true,
  }),

  // ---------------- Stock ----------------
  // "stock.allowNegative" was removed on 15-12-2026: negative stock is impossible for every user and
  // document (owner's decision). A stored value is ignored.
  // "stock.backdatedRequiresApproval" was removed on 15-12-2026: back-dated stock entries are now always
  // refused (Option A, posting/backdating.ts), so an approval could never let one post. A stored value is ignored.
  "stock.lowStockAlerts": def({
    group: "BUSINESS", section: "Stock", label: "Low-stock alerts", input: "boolean",
    schema: z.boolean(), default: true,
  }),
  "purchase.landedCostAllocation": def({
    group: "BUSINESS", section: "Stock", label: "Landed-cost allocation (transport, labour)", input: "select",
    schema: z.enum(["BY_VALUE", "BY_QUANTITY"]), default: "BY_VALUE", sensitive: true,
    options: [{ value: "BY_VALUE", label: "By line value (recommended)" }, { value: "BY_QUANTITY", label: "By quantity" }],
  }),

  // ---------------- Cash & bank ----------------
  "payments.overdrawPolicy": def({
    group: "BUSINESS", section: "Cash & Bank", label: "Payments that would take a cash or bank account below zero", input: "select",
    help: "Checked on the payment date and every later date. An override needs the Accounting approve permission and a reason, and is audited.",
    schema: z.enum(["BLOCK", "APPROVER_OVERRIDE", "ALLOW"]), default: "BLOCK", sensitive: true,
    options: [
      { value: "BLOCK", label: "Block (recommended)" },
      { value: "APPROVER_OVERRIDE", label: "Block, but an accounting approver may allow it with a reason" },
      { value: "ALLOW", label: "Allow (no check)" },
    ],
  }),

  // ---------------- Posting ----------------
  "posting.journalApprovalThreshold": def({
    group: "BUSINESS", section: "Posting & Approvals", label: "Journal vouchers and reversals above this amount need approval (৳)", input: "number",
    schema: moneyStr, default: "50000", sensitive: true, adminOnly: true,
    help: "Journal vouchers and reversals of vouchers, expenses and income above this amount need a second person's approval. Only an Admin or Super Admin may change it.",
  }),

  // ---------------- Notifications ----------------
  "notify.lowStock": def({ group: "NOTIFICATION", section: "In-app", label: "Notify on low stock", input: "boolean", schema: z.boolean(), default: true }),
  "notify.approvalPending": def({ group: "NOTIFICATION", section: "In-app", label: "Notify approvers of pending approvals", input: "boolean", schema: z.boolean(), default: true }),
  "notify.lowStockEmail": def({ group: "NOTIFICATION", section: "SMS / Email", label: "E-mail low-stock alerts to staff", help: "To active users who can view stock and have an e-mail address. Needs \"Notify on low stock\".", input: "boolean", schema: z.boolean(), default: false }),
  "notify.lowStockSms": def({ group: "NOTIFICATION", section: "SMS / Email", label: "SMS low-stock alerts to staff", help: "Log-only: no SMS provider is approved, so SMS are recorded, not sent.", input: "boolean", schema: z.boolean(), default: false }),
  "notify.smsPayment": def({ group: "NOTIFICATION", section: "SMS / Email", label: "Send payment confirmation SMS", help: "Log-only: no SMS provider is approved, so SMS are recorded, not sent. Customers who opted out are skipped.", input: "boolean", schema: z.boolean(), default: false }),
  "notify.emailPayment": def({ group: "NOTIFICATION", section: "SMS / Email", label: "E-mail payment confirmations to customers", help: "Customers without an e-mail address or who opted out are skipped.", input: "boolean", schema: z.boolean(), default: false }),
  "notify.dueReminderDays": def({
    group: "NOTIFICATION", section: "SMS / Email", label: "Due reminder after (days)", help: "Default overdue days in the due reminder filter.", input: "number",
    schema: z.coerce.number().int().min(0).max(365), default: 7,
  }),
  "messaging.reminderRepeatDays": def({
    group: "NOTIFICATION", section: "SMS / Email", label: "Days before a customer can be reminded again", help: "A due reminder to the same customer on the same channel is skipped within this many days.", input: "number",
    schema: z.coerce.number().int().min(1).max(90), default: 7,
  }),
  "notify.smsInvoice": def({ group: "NOTIFICATION", section: "SMS / Email", label: "Send invoice SMS to customers", input: "boolean", schema: z.boolean(), default: false, unavailable: "Not available in Phase 5" }),
  "notify.emailInvoice": def({ group: "NOTIFICATION", section: "SMS / Email", label: "Email invoices to customers", input: "boolean", schema: z.boolean(), default: false, unavailable: "Not available in Phase 5" }),
} as const;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTINGS)[K]["schema"]>;
export type SettingsMap = { [K in SettingKey]: SettingValue<K> };

export const isSettingKey = (k: string): k is SettingKey => k in SETTINGS;

export function settingDefaults(): SettingsMap {
  return Object.fromEntries(Object.entries(SETTINGS).map(([k, d]) => [k, d.default])) as SettingsMap;
}

/** Default document-number prefixes; the FY code (e.g. 2627) is appended per financial year. */
export const DOC_TYPES = {
  JOURNAL: { label: "Journal entry", prefix: "JE" },
  SALE: { label: "Sales invoice", prefix: "INV" },
  SALES_ORDER: { label: "Sales order", prefix: "SO" },
  SALES_RETURN: { label: "Sales return", prefix: "SR" },
  SALES_PAYMENT: { label: "Money receipt", prefix: "MR" },
  PURCHASE: { label: "Purchase", prefix: "PUR" },
  PURCHASE_RETURN: { label: "Purchase return", prefix: "PR" },
  PURCHASE_PAYMENT: { label: "Supplier payment", prefix: "SP" },
  STOCK_ADJUSTMENT: { label: "Stock adjustment", prefix: "ADJ" },
  STOCK_COUNT: { label: "Stock count", prefix: "CNT" },
  VOUCHER_RECEIPT: { label: "Receipt voucher", prefix: "RV" },
  VOUCHER_PAYMENT: { label: "Payment voucher", prefix: "PV" },
  VOUCHER_CONTRA: { label: "Contra voucher", prefix: "CV" },
  VOUCHER_JOURNAL: { label: "Journal voucher", prefix: "JV" },
  EXPENSE: { label: "Expense", prefix: "EX" },
  INCOME: { label: "Other income", prefix: "IN" },
  FIELD_COLLECTION: { label: "Field collection (SR/DSR)", prefix: "FC" },
  SR_DEPOSIT: { label: "SR/DSR deposit", prefix: "SRD" },
  SR_WRITE_OFF: { label: "SR/DSR shortage write-off", prefix: "SWO" },
  COMMISSION_OFFSET: { label: "Commission offset", prefix: "COF" },
  SR_WRITE_OFF_REVERSAL: { label: "SR/DSR shortage write-off reversal", prefix: "SWR" },
  COMMISSION_OFFSET_REVERSAL: { label: "Commission offset reversal", prefix: "COR" },
  COMMISSION_STATEMENT: { label: "Commission statement", prefix: "CMS" },
  COMMISSION_PAYMENT: { label: "Commission payment", prefix: "CMP" },
  COMMISSION_PAYMENT_REVERSAL: { label: "Commission payment reversal", prefix: "CPR" },
  SALARY_SHEET: { label: "Salary sheet", prefix: "SAL" },
  SALARY_PAYMENT: { label: "Salary payment", prefix: "SLP" },
  SALARY_SHEET_REVERSAL: { label: "Salary sheet reversal", prefix: "SAR" },
  SALARY_PAYMENT_REVERSAL: { label: "Salary payment reversal", prefix: "SPR" },
} as const;
export type DocType = keyof typeof DOC_TYPES;

/** "2026-07-01".."2027-06-30" → "2627"; calendar-year FY → "2026". */
export function fyCode(startISO: string, endISO: string): string {
  const ys = startISO.slice(0, 4);
  const ye = endISO.slice(0, 4);
  return ys === ye ? ys : `${ys.slice(2)}${ye.slice(2)}`;
}
