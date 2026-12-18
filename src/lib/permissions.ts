/**
 * Permission catalogue: module × action. Shared by seed, server guards and UI.
 * Adding a module here + re-running the seed is all that is needed to expose it to roles.
 */
export const ACTIONS = ["VIEW", "CREATE", "EDIT", "POST", "APPROVE", "DELETE", "EXPORT", "PRINT"] as const;
export type Action = (typeof ACTIONS)[number];

const MASTER: Action[] = ["VIEW", "CREATE", "EDIT", "DELETE", "EXPORT", "PRINT"];
const DOCUMENT: Action[] = ["VIEW", "CREATE", "EDIT", "POST", "APPROVE", "DELETE", "EXPORT", "PRINT"];

export const MODULES = {
  dashboard: { label: "Dashboard", actions: ["VIEW"] },
  products: { label: "Products", actions: MASTER },
  purchases: { label: "Products Receive (Purchases)", actions: DOCUMENT },
  orders: { label: "Order Management", actions: DOCUMENT },
  sales: { label: "Sales", actions: DOCUMENT },
  stock: { label: "Stock", actions: DOCUMENT },
  suppliers: { label: "Suppliers", actions: MASTER },
  sr: { label: "SR & DSR", actions: DOCUMENT },
  customers: { label: "Retailers & Dealers", actions: MASTER },
  accounting: { label: "Transactions & Accounting", actions: DOCUMENT },
  staff: { label: "Staff", actions: MASTER },
  reports: { label: "Reports", actions: ["VIEW", "EXPORT", "PRINT"] },
  messaging: { label: "SMS & Email", actions: ["VIEW", "CREATE", "EDIT", "DELETE"] },
  imports: { label: "Data Import", actions: ["VIEW", "CREATE", "POST"] },
  approvals: { label: "Approvals", actions: ["VIEW", "APPROVE"] },
  users: { label: "User Accounts", actions: ["VIEW", "CREATE", "EDIT", "DELETE"] },
  roles: { label: "Roles & Permissions", actions: ["VIEW", "CREATE", "EDIT", "DELETE"] },
  settings: { label: "Settings", actions: ["VIEW", "EDIT", "APPROVE"] }, // APPROVE = sensitive settings (VAT, stock policy)
  audit: { label: "Audit Logs & Login History", actions: ["VIEW", "EXPORT"] },
  // Phase 5 (docs/PHASE5_PLAN.md §8). Salary amounts, sheets and salary reports live behind their own module, so the
  // existing `staff` grants (employee profiles) never reveal salaries (B2).
  salary: { label: "Salary", actions: ["VIEW", "CREATE", "POST", "APPROVE", "EXPORT", "PRINT"] },
  // Entering a pending field collection (B3, C2). Deliberately not `sr:CREATE`, which creates reps; posting stays `sr:POST`.
  field_collections: { label: "Field Collection Entry", actions: ["CREATE"] },
} as const satisfies Record<string, { label: string; actions: readonly Action[] }>;

export type Module = keyof typeof MODULES;
export type PermissionKey = `${Module}:${Action}`;

export const permKey = (m: Module, a: Action): PermissionKey => `${m}:${a}`;

export function allPermissionKeys(): PermissionKey[] {
  return (Object.keys(MODULES) as Module[]).flatMap((m) =>
    (MODULES[m].actions as readonly Action[]).map((a) => permKey(m, a)),
  );
}

export function isValidPermission(m: string, a: string): boolean {
  const mod = (MODULES as Record<string, { actions: readonly string[] }>)[m];
  return !!mod && mod.actions.includes(a);
}

export const ROLE_CODES = [
  "SUPER_ADMIN",
  "ADMIN",
  "ACCOUNTANT",
  "MANAGER",
  "SALES_MANAGER",
  "SALES_REPRESENTATIVE",
  "DATA_ENTRY_OPERATOR",
] as const;
export type RoleCode = (typeof ROLE_CODES)[number];
export const SUPER_ADMIN = "SUPER_ADMIN";

type Grant = Partial<Record<Module, readonly Action[] | "ALL">>;

const grant = (g: Grant): PermissionKey[] =>
  (Object.entries(g) as [Module, readonly Action[] | "ALL"][]).flatMap(([m, acts]) => {
    const allowed = MODULES[m].actions as readonly Action[];
    const list = acts === "ALL" ? allowed : acts.filter((a) => allowed.includes(a));
    return list.map((a) => permKey(m, a));
  });

/** Default permission matrix. Editable afterwards in Settings → Roles (except Super Admin). */
export const DEFAULT_ROLES: Record<RoleCode, { name: string; description: string; permissions: PermissionKey[] }> = {
  SUPER_ADMIN: {
    name: "Super Admin",
    description: "Unrestricted access, including roles and other administrators. Cannot be edited.",
    permissions: allPermissionKeys(),
  },
  ADMIN: {
    name: "Admin",
    description: "Full business administration. Cannot manage Super Admin accounts.",
    permissions: allPermissionKeys(),
  },
  ACCOUNTANT: {
    name: "Accountant",
    description: "Accounting, payments, collections, financial reports and approvals.",
    permissions: grant({
      dashboard: "ALL",
      accounting: "ALL",
      purchases: ["VIEW", "POST", "EXPORT", "PRINT"],
      sales: ["VIEW", "POST", "EXPORT", "PRINT"],
      orders: ["VIEW"],
      stock: ["VIEW", "EXPORT", "PRINT"],
      products: ["VIEW", "EXPORT"],
      suppliers: ["VIEW", "EDIT", "EXPORT", "PRINT"],
      customers: ["VIEW", "EDIT", "EXPORT", "PRINT"],
      sr: ["VIEW", "POST", "APPROVE", "EXPORT", "PRINT"],
      staff: ["VIEW"],
      salary: "ALL", // Phase 5, B2: salary only for Admin and Accountant
      field_collections: ["CREATE"], // Phase 5, C2: office entry
      reports: "ALL",
      imports: ["VIEW", "CREATE", "POST"],
      approvals: "ALL",
      audit: ["VIEW"],
      settings: ["VIEW"],
    }),
  },
  MANAGER: {
    name: "Manager",
    description: "Operations: products, purchasing, stock, sales and approvals.",
    permissions: grant({
      dashboard: "ALL",
      products: "ALL",
      purchases: "ALL",
      orders: "ALL",
      sales: "ALL",
      stock: "ALL",
      suppliers: "ALL",
      customers: "ALL",
      sr: "ALL",
      staff: ["VIEW", "CREATE", "EDIT", "EXPORT", "PRINT"],
      accounting: ["VIEW", "EXPORT", "PRINT"],
      reports: "ALL",
      messaging: ["VIEW", "CREATE", "EDIT"],
      imports: "ALL",
      approvals: "ALL",
      users: ["VIEW"],
      settings: ["VIEW"],
      audit: ["VIEW"],
    }),
  },
  SALES_MANAGER: {
    name: "Sales Manager",
    description: "Orders, invoices, customers and the SR/DSR team.",
    permissions: grant({
      dashboard: "ALL",
      orders: "ALL",
      sales: ["VIEW", "CREATE", "EDIT", "POST", "APPROVE", "EXPORT", "PRINT"],
      customers: ["VIEW", "CREATE", "EDIT", "EXPORT", "PRINT"],
      sr: ["VIEW", "CREATE", "EDIT", "POST", "EXPORT", "PRINT"],
      products: ["VIEW"],
      stock: ["VIEW"],
      reports: "ALL",
      messaging: ["VIEW", "CREATE"],
      approvals: ["VIEW"],
    }),
  },
  SALES_REPRESENTATIVE: {
    name: "Sales Representative",
    description: "SR/DSR: takes orders and tracks own sales and collections.",
    permissions: grant({
      dashboard: ["VIEW"],
      orders: ["VIEW", "CREATE", "EDIT", "PRINT"],
      sales: ["VIEW", "PRINT"],
      customers: ["VIEW", "CREATE"],
      products: ["VIEW"],
      stock: ["VIEW"],
      sr: ["VIEW"],
      field_collections: ["CREATE"], // Phase 5, B3: own assigned customers only (scoped in the service)
    }),
  },
  DATA_ENTRY_OPERATOR: {
    name: "Data Entry Operator",
    description: "Creates draft documents and master data; cannot post or approve.",
    permissions: grant({
      dashboard: ["VIEW"],
      products: ["VIEW", "CREATE", "EDIT"],
      purchases: ["VIEW", "CREATE", "EDIT", "PRINT"],
      orders: ["VIEW", "CREATE", "EDIT", "PRINT"],
      sales: ["VIEW", "CREATE", "EDIT", "PRINT"],
      stock: ["VIEW", "CREATE"],
      suppliers: ["VIEW", "CREATE", "EDIT"],
      customers: ["VIEW", "CREATE", "EDIT"],
      imports: ["VIEW", "CREATE"],
    }),
  },
};
