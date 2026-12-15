import type { Module } from "./permissions";

/** Phase currently delivered. Sidebar shows only modules whose phase <= this (no dead links). */
export const DELIVERED_PHASE = 1;

export interface NavItem {
  label: string;
  href: string;
  icon: string; // lucide icon name, resolved in the Sidebar component
  module: Module;
  phase: number;
  children?: { label: string; href: string; module: Module }[];
}

/** The 15 sidebar sections in the agreed order. */
export const NAV: NavItem[] = [
  { label: "Dashboard", href: "/", icon: "LayoutDashboard", module: "dashboard", phase: 1 },
  { label: "Products", href: "/products", icon: "Package", module: "products", phase: 2 },
  { label: "Products Receive", href: "/purchases", icon: "PackagePlus", module: "purchases", phase: 2 },
  { label: "Order Management", href: "/orders", icon: "ClipboardList", module: "orders", phase: 3 },
  { label: "Sales", href: "/sales", icon: "ShoppingCart", module: "sales", phase: 3 },
  { label: "Stock", href: "/stock", icon: "Warehouse", module: "stock", phase: 2 },
  { label: "Supplier", href: "/suppliers", icon: "Truck", module: "suppliers", phase: 2 },
  { label: "SR & DSR", href: "/sr", icon: "UserCheck", module: "sr", phase: 5 },
  { label: "Retailer", href: "/customers", icon: "Store", module: "customers", phase: 3 },
  { label: "Transaction", href: "/accounting", icon: "ArrowLeftRight", module: "accounting", phase: 4 },
  { label: "Staff", href: "/staff", icon: "Users", module: "staff", phase: 5 },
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
