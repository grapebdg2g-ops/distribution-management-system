/** Default Chart of Accounts (docs/DATABASE.md §4). Seeded once; editable later except system accounts. */
export type CoaSeed = {
  code: string;
  name: string;
  type: "ASSET" | "LIABILITY" | "EQUITY" | "INCOME" | "EXPENSE";
  parent?: string;
  group?: boolean;
  key?: string;
  inactive?: boolean;
};

export const COA: CoaSeed[] = [
  { code: "1000", name: "Assets", type: "ASSET", group: true },
  { code: "1100", name: "Current Assets", type: "ASSET", parent: "1000", group: true },
  { code: "1110", name: "Cash in Hand", type: "ASSET", parent: "1100", key: "CASH" },
  { code: "1120", name: "Bank Accounts", type: "ASSET", parent: "1100", group: true },
  { code: "1130", name: "Mobile Banking", type: "ASSET", parent: "1100", group: true },
  { code: "1200", name: "Accounts Receivable", type: "ASSET", parent: "1100", key: "AR" },
  { code: "1250", name: "SR/DSR Receivable", type: "ASSET", parent: "1100", key: "SR_RECEIVABLE" },
  { code: "1300", name: "Inventory", type: "ASSET", parent: "1100", key: "INVENTORY" },
  { code: "1400", name: "VAT Input", type: "ASSET", parent: "1100", key: "VAT_INPUT", inactive: true },
  { code: "1500", name: "Advances & Prepayments", type: "ASSET", parent: "1100" },
  { code: "1600", name: "Fixed Assets", type: "ASSET", parent: "1000", group: true },
  { code: "1610", name: "Furniture & Equipment", type: "ASSET", parent: "1600" },
  { code: "1620", name: "Vehicles", type: "ASSET", parent: "1600" },

  { code: "2000", name: "Liabilities", type: "LIABILITY", group: true },
  { code: "2100", name: "Accounts Payable", type: "LIABILITY", parent: "2000", key: "AP" },
  { code: "2200", name: "VAT Payable", type: "LIABILITY", parent: "2000", key: "VAT_OUTPUT", inactive: true },
  { code: "2300", name: "Commission Payable", type: "LIABILITY", parent: "2000", key: "COMMISSION_PAYABLE" },
  { code: "2400", name: "Salaries Payable", type: "LIABILITY", parent: "2000" },
  // Phase 5 Step 6 (S1): salary documents only; 2400 above stays unchanged.
  { code: "2410", name: "Salaries Payable (Payroll)", type: "LIABILITY", parent: "2000", key: "PAYROLL_PAYABLE" },
  { code: "2500", name: "Loans", type: "LIABILITY", parent: "2000" },

  { code: "3000", name: "Equity", type: "EQUITY", group: true },
  { code: "3100", name: "Owner's Capital", type: "EQUITY", parent: "3000", key: "CAPITAL" },
  { code: "3200", name: "Drawings", type: "EQUITY", parent: "3000", key: "DRAWINGS" },
  { code: "3300", name: "Retained Earnings", type: "EQUITY", parent: "3000", key: "RETAINED_EARNINGS" },
  { code: "3900", name: "Opening Balance Equity", type: "EQUITY", parent: "3000", key: "OPENING_EQUITY" },

  { code: "4000", name: "Income", type: "INCOME", group: true },
  { code: "4100", name: "Sales - Wholesale", type: "INCOME", parent: "4000", key: "SALES_WHOLESALE" },
  { code: "4200", name: "Sales - Retail", type: "INCOME", parent: "4000", key: "SALES_RETAIL" },
  { code: "4300", name: "Sales Returns", type: "INCOME", parent: "4000", key: "SALES_RETURNS" },
  { code: "4400", name: "Sales Discount", type: "INCOME", parent: "4000", key: "SALES_DISCOUNT" },
  { code: "4500", name: "Delivery Charge Income", type: "INCOME", parent: "4000", key: "DELIVERY_INCOME" },
  { code: "4900", name: "Other Income", type: "INCOME", parent: "4000", key: "OTHER_INCOME" },

  { code: "5000", name: "Cost of Sales", type: "EXPENSE", group: true },
  { code: "5100", name: "Cost of Goods Sold", type: "EXPENSE", parent: "5000", key: "COGS" },
  { code: "5200", name: "Inventory Adjustment / Shrinkage", type: "EXPENSE", parent: "5000", key: "STOCK_LOSS" },
  { code: "5300", name: "Damaged Stock Write-off", type: "EXPENSE", parent: "5000", key: "STOCK_DAMAGE" },

  { code: "6000", name: "Operating Expenses", type: "EXPENSE", group: true },
  { code: "6100", name: "Salaries & Wages", type: "EXPENSE", parent: "6000", key: "SALARIES_EXPENSE" }, // system account from Phase 5 Step 6 (S1)
  { code: "6200", name: "Rent", type: "EXPENSE", parent: "6000" },
  { code: "6300", name: "Electricity & Utilities", type: "EXPENSE", parent: "6000" },
  { code: "6400", name: "Transportation", type: "EXPENSE", parent: "6000" },
  { code: "6500", name: "Delivery Expenses", type: "EXPENSE", parent: "6000" },
  { code: "6600", name: "Maintenance", type: "EXPENSE", parent: "6000" },
  { code: "6700", name: "Office Expenses", type: "EXPENSE", parent: "6000" },
  { code: "6800", name: "Commission Expense", type: "EXPENSE", parent: "6000", key: "COMMISSION_EXPENSE" },
  { code: "6850", name: "Rounding Difference", type: "EXPENSE", parent: "6000", key: "ROUNDING" },
  // Phase 5 (B7): shortages written off after second-person approval (Dr this / Cr 1250 SR/DSR Receivable).
  { code: "6860", name: "SR/DSR Cash Shortage Write-off", type: "EXPENSE", parent: "6000", key: "SR_SHORTAGE_WRITE_OFF" },
  { code: "6900", name: "Other Expenses", type: "EXPENSE", parent: "6000" },
];

export const EXPENSE_CATEGORIES: [string, string][] = [
  ["Office Expenses", "6700"],
  ["Employee Salaries", "6100"],
  ["Transportation", "6400"],
  ["Delivery Expenses", "6500"],
  ["Electricity Bills", "6300"],
  ["Rent", "6200"],
  ["Maintenance", "6600"],
  ["Other Expenses", "6900"],
];

export const INCOME_CATEGORIES: [string, string][] = [["Other Income", "4900"]];

export const UNITS: [string, string, boolean][] = [
  ["Piece", "pcs", false],
  ["Box", "box", false],
  ["Carton", "ctn", false],
  ["Dozen", "dz", false],
  ["Packet", "pkt", false],
  ["Kilogram", "kg", true],
  ["Litre", "ltr", true],
];
