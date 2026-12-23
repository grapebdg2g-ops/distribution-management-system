/** Excel/CSV import specifications, shared by the server (parsing) and the UI (templates, help). */

export type ImportTypeKey =
  | "PRODUCT_CATEGORIES" | "PRODUCTS" | "SUPPLIERS" | "CUSTOMERS"
  | "OPENING_STOCK" | "CUSTOMER_OPENING_BALANCES" | "SUPPLIER_OPENING_BALANCES" | "MONEY_ACCOUNT_OPENING_BALANCES";

export interface ImportColumn {
  key: string;
  header: string;
  required?: boolean;
  hint: string;
  example: string;
}

export interface ImportSpec {
  label: string;
  description: string;
  /** Opening balances and stock post to the books on a single "as of" date. */
  needsDate: boolean;
  /** Posts journal entries / stock movements (needs extra care). */
  financial: boolean;
  /** Posted only when a second person (with accounting approval rights) approves the checked file. */
  requiresApproval?: boolean;
  columns: ImportColumn[];
}

export const IMPORT_SPECS: Record<ImportTypeKey, ImportSpec> = {
  PRODUCT_CATEGORIES: {
    label: "Product categories",
    description: "Categories and subcategories. Leave Parent blank for a main category; a parent can be created earlier in the same file.",
    needsDate: false, financial: false,
    columns: [
      { key: "name", header: "Name", required: true, hint: "Category name", example: "Beverages" },
      { key: "parent", header: "Parent", hint: "Main category name (for a subcategory)", example: "Food" },
    ],
  },
  PRODUCTS: {
    label: "Products",
    description: "Product master data. Categories and units must exist already; unknown brands are created.",
    needsDate: false, financial: false,
    columns: [
      { key: "code", header: "Code", hint: "Blank = generated (P00001…)", example: "P10001" },
      { key: "name", header: "Name", required: true, hint: "Product name", example: "Mango Juice 250ml" },
      { key: "category", header: "Category", required: true, hint: "Existing main category", example: "Beverages" },
      { key: "subcategory", header: "Subcategory", hint: "Existing subcategory of that category", example: "Juice" },
      { key: "brand", header: "Brand", hint: "Created if it does not exist", example: "Pran" },
      { key: "unit", header: "Unit", required: true, hint: "Unit name or short name (pcs, kg, box…)", example: "pcs" },
      { key: "sku", header: "SKU", hint: "Unique if given", example: "MJ-250" },
      { key: "barcode", header: "Barcode", hint: "Unique if given", example: "8941100500012" },
      { key: "purchasePrice", header: "Purchase Price", required: true, hint: "Up to 4 decimals", example: "18.50" },
      { key: "wholesalePrice", header: "Wholesale Price", required: true, hint: "Up to 2 decimals", example: "21.00" },
      { key: "retailPrice", header: "Retail Price", required: true, hint: "Up to 2 decimals", example: "25.00" },
      { key: "minStock", header: "Min Stock", hint: "Low-stock level (default 0)", example: "24" },
      { key: "description", header: "Description", hint: "Optional", example: "" },
    ],
  },
  SUPPLIERS: {
    label: "Suppliers",
    description: "Supplier master data. Use Supplier opening balances for amounts owed at go-live.",
    needsDate: false, financial: false,
    columns: [
      { key: "code", header: "Code", hint: "Blank = generated (S00001…)", example: "" },
      { key: "companyName", header: "Company Name", required: true, hint: "", example: "Karim Traders" },
      { key: "contactPerson", header: "Contact Person", hint: "", example: "Abdul Karim" },
      { key: "mobile", header: "Mobile", required: true, hint: "01XXXXXXXXX", example: "01711000000" },
      { key: "email", header: "Email", hint: "", example: "" },
      { key: "address", header: "Address", hint: "", example: "Chawkbazar, Dhaka" },
    ],
  },
  CUSTOMERS: {
    label: "Customers (retailers)",
    description: "Customer master data. Use Customer opening balances for dues at go-live.",
    needsDate: false, financial: false,
    columns: [
      { key: "code", header: "Code", hint: "Blank = generated (C00001…)", example: "" },
      { key: "name", header: "Name", required: true, hint: "Owner / contact name", example: "Rahim Uddin" },
      { key: "businessName", header: "Business Name", hint: "Shop name", example: "Rahim Store" },
      { key: "mobile", header: "Mobile", required: true, hint: "01XXXXXXXXX", example: "01811000000" },
      { key: "email", header: "Email", hint: "", example: "" },
      { key: "address", header: "Address", hint: "", example: "Mirpur 10" },
      { key: "area", header: "Area", hint: "Route / market", example: "Mirpur" },
      { key: "type", header: "Type", hint: "WHOLESALE, RETAIL or BOTH (default RETAIL)", example: "RETAIL" },
      { key: "priceTier", header: "Price Tier", hint: "WHOLESALE or RETAIL (default from type)", example: "RETAIL" },
      { key: "creditLimit", header: "Credit Limit", hint: "0 = cash only", example: "20000" },
    ],
  },
  OPENING_STOCK: {
    label: "Opening stock",
    description: "Quantity and unit cost on hand at go-live. Only for products with no stock history. Posts Dr Inventory / Cr Opening Balance Equity after a second person approves it.",
    needsDate: true, financial: true, requiresApproval: true,
    columns: [
      { key: "productCode", header: "Product Code", required: true, hint: "Existing product code", example: "P00001" },
      { key: "qty", header: "Quantity", required: true, hint: "Up to 3 decimals for decimal units", example: "120" },
      { key: "unitCost", header: "Unit Cost", required: true, hint: "Cost per unit, up to 4 decimals", example: "18.50" },
    ],
  },
  CUSTOMER_OPENING_BALANCES: {
    label: "Customer opening balances",
    description: "Dues at go-live. Positive = customer owes you; negative = advance held for the customer. Once per customer. Posted after a second person approves it.",
    needsDate: true, financial: true, requiresApproval: true,
    columns: [
      { key: "code", header: "Customer Code", required: true, hint: "Existing customer code", example: "C00001" },
      { key: "amount", header: "Amount", required: true, hint: "Positive = receivable, negative = advance", example: "5250.00" },
    ],
  },
  SUPPLIER_OPENING_BALANCES: {
    label: "Supplier opening balances",
    description: "Amounts at go-live. Positive = you owe the supplier; negative = advance paid to the supplier. Once per supplier. Posted after a second person approves it.",
    needsDate: true, financial: true, requiresApproval: true,
    columns: [
      { key: "code", header: "Supplier Code", required: true, hint: "Existing supplier code", example: "S00001" },
      { key: "amount", header: "Amount", required: true, hint: "Positive = payable, negative = advance", example: "12000.00" },
    ],
  },
  MONEY_ACCOUNT_OPENING_BALANCES: {
    label: "Cash & bank opening balances",
    description: "Money in each cash, bank and mobile-banking account at go-live. Once per account. Unknown bank and mobile-banking accounts are created. Posts Dr the account / Cr Opening Balance Equity after a second person approves it.",
    needsDate: true, financial: true, requiresApproval: true,
    columns: [
      { key: "name", header: "Account Name", required: true, hint: "Existing account (e.g. Cash in Hand), or a new bank / mobile-banking account", example: "Cash in Hand" },
      { key: "type", header: "Type", hint: "CASH, BANK or MOBILE_BANKING (required for a new account)", example: "CASH" },
      { key: "bankName", header: "Bank / Provider", hint: "New account: bank name, or bKash / Nagad / Rocket", example: "" },
      { key: "accountNumber", header: "Account Number", hint: "New account: bank account or wallet number", example: "" },
      { key: "branch", header: "Branch", hint: "Optional (bank accounts)", example: "" },
      { key: "amount", header: "Opening Balance", required: true, hint: "Money in the account on the opening date (more than 0)", example: "25000.00" },
    ],
  },
};

export const IMPORT_TYPES = Object.keys(IMPORT_SPECS) as ImportTypeKey[];
export const isImportType = (t: string): t is ImportTypeKey => t in IMPORT_SPECS;

export const IMPORT_LIMITS = { maxBytes: 5 * 1024 * 1024, maxRows: 5000 } as const;

export type RowStatus = "VALID" | "ERROR" | "DUPLICATE";

/** A parsed spreadsheet row with its validation outcome. */
export interface ImportRow {
  row: number; // spreadsheet row number (header = 1)
  raw: Record<string, string>;
  status: RowStatus;
  messages: string[];
  /** Notes that do not block the row (e.g. "new brand will be created"). */
  notes?: string[];
}

/** Header text → column key: case, spaces and punctuation are ignored. */
export const normalizeHeader = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * CSV cell, quoted when needed, with spreadsheet-formula injection neutralised. A text starting with "-" stays as it is
 * only when it is a plain number (or the dash alone): "-2+3+cmd|x" would be read as a formula (Phase 5 Step 8a).
 */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+@\t\r\n]/.test(s) || (/^-./s.test(s) && !/^-\d+(\.\d+)?$/.test(s))) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csvLine = (cells: unknown[]) => cells.map(csvCell).join(",");
