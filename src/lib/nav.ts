import type { Module } from "./permissions";

/** Phase currently delivered. Sidebar shows only modules whose phase <= this (no dead links). */
export const DELIVERED_PHASE = 4;

export interface NavItem {
  label: string;
  href: string;
  icon: string; // lucide icon name, resolved in the Sidebar component
  module: Module;
  phase: number;
  /** Shown to SR self-service accounts (P5-Q5): the page applies the rep scope. */
  selfService?: boolean;
  children?: { label: string; href: string; module: Module; selfService?: boolean }[];
}

/** Modules without customer or rep data, open to SR self-service accounts (mirrors SELF_SERVICE_OPEN_MODULES). */
export const SELF_SERVICE_OPEN_NAV_MODULES: readonly Module[] = ["products"];

/** The 15 sidebar sections in the agreed order. */
export const NAV: NavItem[] = [
  { label: "Dashboard", href: "/", icon: "LayoutDashboard", module: "dashboard", phase: 1, selfService: true },
  {
    label: "Products", href: "/products", icon: "Package", module: "products", phase: 2,
    children: [
      { label: "Products", href: "/products", module: "products" },
      { label: "Categories", href: "/products/categories", module: "products" },
      { label: "Brands", href: "/products/brands", module: "products" },
      { label: "Units", href: "/products/units", module: "products" },
      { label: "Data Import", href: "/products/import", module: "imports" },
    ],
  },
  {
    label: "Products Receive", href: "/purchases", icon: "PackagePlus", module: "purchases", phase: 2,
    children: [
      { label: "Purchases", href: "/purchases", module: "purchases" },
      { label: "Purchase Returns", href: "/purchases/returns", module: "purchases" },
      { label: "Supplier Payments", href: "/purchases/payments", module: "purchases" },
    ],
  },
  {
    label: "Order Management", href: "/orders", icon: "ClipboardList", module: "orders", phase: 3, selfService: true,
    children: [
      { label: "Sales Orders", href: "/orders", module: "orders", selfService: true },
      { label: "Pending Quantities", href: "/orders/pending", module: "orders" },
    ],
  },
  {
    label: "Sales", href: "/sales", icon: "ShoppingCart", module: "sales", phase: 3, selfService: true,
    children: [
      { label: "Invoices", href: "/sales", module: "sales", selfService: true },
      { label: "Collections", href: "/sales/collections", module: "sales", selfService: true },
      { label: "Sales Returns", href: "/sales/returns", module: "sales" },
      { label: "Registers", href: "/sales/registers", module: "sales" },
      { label: "Approvals", href: "/sales/approvals", module: "approvals" },
    ],
  },
  {
    label: "Stock", href: "/stock", icon: "Warehouse", module: "stock", phase: 2,
    children: [
      { label: "Stock & Valuation", href: "/stock", module: "stock" },
      { label: "Movements", href: "/stock/movements", module: "stock" },
      { label: "Adjustments", href: "/stock/adjustments", module: "stock" },
      { label: "Stock Counts", href: "/stock/counts", module: "stock" },
      { label: "Approvals", href: "/stock/approvals", module: "approvals" },
      { label: "Warehouse", href: "/stock/warehouse", module: "stock" },
    ],
  },
  { label: "Supplier", href: "/suppliers", icon: "Truck", module: "suppliers", phase: 2 },
  {
    label: "SR & DSR", href: "/sr", icon: "UserCheck", module: "sr", phase: 3, selfService: true,
    children: [
      { label: "SR / DSR", href: "/sr", module: "sr", selfService: true },
      { label: "Field Collections", href: "/sr/field-collections", module: "sr", selfService: true },
      { label: "Deposits", href: "/sr/deposits", module: "sr", selfService: true },
      { label: "Shortage Write-offs", href: "/sr/write-offs", module: "sr", selfService: true },
      { label: "Commission", href: "/sr/commission", module: "sr", selfService: true },
      { label: "Targets", href: "/sr/targets", module: "sr", selfService: true },
      { label: "Commission Offsets", href: "/sr/offsets", module: "sr", selfService: true },
      { label: "Approvals", href: "/sr/approvals", module: "approvals" },
      { label: "Areas", href: "/sr/areas", module: "sr" },
    ],
  },
  {
    label: "Retailer", href: "/customers", icon: "Store", module: "customers", phase: 3, selfService: true,
    children: [
      { label: "Customers", href: "/customers", module: "customers", selfService: true },
      { label: "Due List & Ageing", href: "/customers/dues", module: "customers", selfService: true },
    ],
  },
  {
    label: "Accounting", href: "/accounting", icon: "ArrowLeftRight", module: "accounting", phase: 4,
    children: [
      { label: "Overview", href: "/accounting", module: "accounting" },
      { label: "Chart of Accounts", href: "/accounting/chart-of-accounts", module: "accounting" },
      { label: "Money Accounts", href: "/accounting/money-accounts", module: "accounting" },
      { label: "Vouchers", href: "/accounting/vouchers", module: "accounting" },
      { label: "Expenses", href: "/accounting/expenses", module: "accounting" },
      { label: "Other Income", href: "/accounting/income", module: "accounting" },
      { label: "Expense Categories", href: "/accounting/expense-categories", module: "accounting" },
      { label: "Income Categories", href: "/accounting/income-categories", module: "accounting" },
      { label: "Opening Balances", href: "/accounting/opening-balances", module: "accounting" },
      { label: "Approvals", href: "/accounting/approvals", module: "approvals" },
      { label: "Statements", href: "/accounting/statements", module: "reports" },
    ],
  },
  {
    // OD-14 (Step 6e): Salary sits under Staff and shows only to salary:VIEW holders; hidden with the section while DELIVERED_PHASE = 4.
    label: "Staff", href: "/staff", icon: "Users", module: "staff", phase: 5,
    children: [
      { label: "Employees", href: "/staff", module: "staff" },
      { label: "Salary", href: "/salary", module: "salary" },
    ],
  },
  { label: "Reports", href: "/reports", icon: "BarChart3", module: "reports", phase: 5 },
  { label: "SMS & Email", href: "/messaging", icon: "MessageSquare", module: "messaging", phase: 5 },
  {
    label: "User Account", href: "/users", icon: "UserCog", module: "users", phase: 1,
    children: [
      { label: "Users", href: "/users", module: "users" },
      { label: "Roles & Permissions", href: "/users/roles", module: "roles" },
    ],
  },
  {
    label: "Settings", href: "/settings", icon: "Settings", module: "settings", phase: 1,
    children: [
      { label: "Company", href: "/settings", module: "settings" },
      { label: "Business", href: "/settings/business", module: "settings" },
      { label: "Financial Years", href: "/settings/financial-years", module: "settings" },
      { label: "Invoice Numbering", href: "/settings/numbering", module: "settings" },
      { label: "Notifications", href: "/settings/notifications", module: "settings" },
      { label: "Audit Logs", href: "/settings/audit-logs", module: "audit" },
      { label: "Login History", href: "/settings/login-history", module: "audit" },
      { label: "Backup", href: "/settings/backup", module: "settings" },
    ],
  },
];
