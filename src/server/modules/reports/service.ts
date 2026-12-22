import "server-only";
import { prisma } from "../../db";
import { forbidden, notFound } from "../../errors";
import { can, type AuthContext } from "../../auth/session";
import { SELF_SERVICE_DENIED } from "../sr/scope";
import type { Module } from "@/lib/permissions";
import { auditExport, type Meta } from "../../reports/export-audit";
import { reportStamp } from "../../reports/stamp";
import type { ReportTable } from "../../reports/types";
import { EVENT_LABELS } from "@/lib/messaging";
import { DELIVERY_NAMES, STATUS_NAMES, type FilterKey, type ReportQuery } from "./filters";
import { profitReport, salesReport, type SalesGroup } from "./sales";
import { collectionsReport, fieldCashReport } from "./collections";
import { receivablesReport, supplierDuesReport, type ReceivableGroup } from "./balances";
import { purchasesReport } from "./purchases";
import { adjustmentsReport, commissionReport, depositsReport, deliveryLogReport, repBalancesReport, repStatementReport, targetsReport } from "./sr";
import { reorderList, slowStock, stockMovementSummary, stockSummary } from "./stock";

/**
 * The one report service (P5-Q11): every report is defined once here, and the screen, CSV, XLSX, PDF and print page all
 * read the same `runReport` result. A report needs reports:VIEW and its module's own view permission (plan §8).
 */
export interface ReportDef {
  title: string;
  about: string;
  group: string;
  needs: Module[];
  filters: FilterKey[];
  run: (q: ReportQuery) => Promise<ReportTable>;
}

const SALES_FILTERS: FilterKey[] = ["period", "compare", "channel", "rep", "area", "category", "brand"];
const sales = (group: SalesGroup, title: string, about: string): ReportDef => ({ title, about, group: "Sales", needs: ["sales"], filters: SALES_FILTERS, run: (q) => salesReport(group, title, q) });
const profit = (group: SalesGroup, title: string, about: string): ReportDef => ({ title, about, group: "Gross profit", needs: ["sales"], filters: ["period", "channel", "rep", "area", "category", "brand"], run: (q) => profitReport(group, title, q) });
const receivables = (group: ReceivableGroup, title: string, about: string): ReportDef => ({ title, about, group: "Receivables", needs: ["customers"], filters: ["asOf", "rep", "area"], run: (q) => receivablesReport(group, title, q) });
const def = (group: string, needs: Module[], filters: FilterKey[], title: string, about: string, run: (title: string, q: ReportQuery) => Promise<ReportTable>): ReportDef => ({ title, about, group, needs, filters, run: (q) => run(title, q) });

export const REPORT_DEFS = {
  "sales-by-product": sales("product", "Sales by product", "Quantity, sales, returns and net sales of each product."),
  "sales-by-category": sales("category", "Sales by category", "Net sales of each product category."),
  "sales-by-brand": sales("brand", "Sales by brand", "Net sales of each brand."),
  "sales-by-customer": sales("customer", "Sales by customer", "Net sales to each customer."),
  "sales-by-rep": sales("rep", "Sales by SR / DSR", "Net sales on each SR or DSR's invoices."),
  "sales-by-area": sales("area", "Sales by area", "Net sales by the customers' area."),
  "sales-by-channel": sales("channel", "Sales by channel", "Wholesale against retail."),
  "collections-by-rep": def("Collections", ["sales"], ["period", "rep", "account"], "Collections by SR / DSR", "Money received, by the SR or DSR credited.", (t, q) => collectionsReport("rep", t, q)),
  "collections-by-account": def("Collections", ["sales"], ["period", "rep", "account"], "Collections by account", "Money received into each cash, bank or mobile account.", (t, q) => collectionsReport("account", t, q)),
  "field-cash": def("Collections", ["sales", "sr"], ["period", "rep"], "Field collections and deposits", "What each SR or DSR collected, deposited and still holds.", fieldCashReport),
  "receivables-by-customer": receivables("customer", "Receivables and ageing", "What each customer owes, by age of invoice."),
  "receivables-by-rep": receivables("rep", "Receivables by SR / DSR", "Dues of each SR or DSR's customers, by age."),
  "receivables-by-area": receivables("area", "Receivables by area", "Dues of each area's customers, by age."),
  "profit-by-product": profit("product", "Gross profit by product", "Net sales, cost and margin of each product."),
  "profit-by-category": profit("category", "Gross profit by category", "Net sales, cost and margin of each category."),
  "profit-by-customer": profit("customer", "Gross profit by customer", "Net sales, cost and margin of each customer."),
  "profit-by-rep": profit("rep", "Gross profit by SR / DSR", "Net sales, cost and margin on each SR or DSR's invoices."),
  "stock-summary": def("Stock", ["stock"], ["asOf", "category", "brand"], "Stock summary", "Quantity, average cost and value on any day.", stockSummary),
  "stock-movements": def("Stock", ["stock"], ["period", "category", "brand"], "Stock movement summary", "Start, in, out and end quantity of each product.", stockMovementSummary),
  "slow-stock": def("Stock", ["stock"], ["days", "category", "brand"], "Slow and non-moving stock", "In stock but not sold lately, or never sold.", slowStock),
  "reorder-list": def("Stock", ["stock"], ["category", "brand"], "Reorder list", "Products at or below their minimum stock.", reorderList),
  "purchases-by-supplier": def("Purchases", ["purchases"], ["period", "supplier", "category"], "Purchases by supplier", "Purchases, returns and net from each supplier.", (t, q) => purchasesReport("supplier", t, q)),
  "purchases-by-product": def("Purchases", ["purchases"], ["period", "supplier", "category"], "Purchases by product", "Quantity, purchases and returns of each product.", (t, q) => purchasesReport("product", t, q)),
  "supplier-dues": def("Suppliers", ["suppliers"], ["asOf"], "Supplier dues and ageing", "What we owe each supplier, by age of purchase.", supplierDuesReport),
  "sr-balances": def("SR / DSR", ["sr"], ["asOf", "rep"], "SR / DSR balances", "Cash each SR or DSR holds and commission we owe them.", repBalancesReport),
  "sr-statement": def("SR / DSR", ["sr"], ["period", "rep"], "SR / DSR statement", "Every entry on one SR or DSR's cash account.", repStatementReport),
  "sr-deposits": def("SR / DSR", ["sr"], ["period", "rep", "account"], "SR / DSR deposits", "Field cash paid in, by deposit.", depositsReport),
  "sr-write-offs": def("SR / DSR", ["sr"], ["period", "rep"], "Shortage write-offs", "Approved write-offs of missing cash.", (t, q) => adjustmentsReport("writeOff", t, q)),
  "commission-offsets": def("SR / DSR", ["sr"], ["period", "rep"], "Commission offsets", "Commission used to settle held cash.", (t, q) => adjustmentsReport("offset", t, q)),
  "commission-statements": def("SR / DSR", ["sr"], ["months", "rep", "commissionStatus"], "Commission statements", "Commission of each SR or DSR by month.", commissionReport),
  "target-achievement": def("SR / DSR", ["sr"], ["months", "rep", "area"], "Target achievement", "Sales and collections against target by month.", targetsReport),
  "delivery-log": def("Messaging", ["messaging"], ["period", "event", "medium", "messageStatus"], "Message delivery log", "SMS and e-mails queued, sent or failed.", deliveryLogReport),
} satisfies Record<string, ReportDef>;
export type ReportKey = keyof typeof REPORT_DEFS;
export const REPORT_KEYS = Object.keys(REPORT_DEFS) as ReportKey[];
export const isReportKey = (k: string): k is ReportKey => Object.hasOwn(REPORT_DEFS, k);

export type ReportAction = "VIEW" | "EXPORT" | "PRINT";

export function reportAllowed(auth: AuthContext, key: ReportKey, action: ReportAction = "VIEW") {
  const def: ReportDef = REPORT_DEFS[key];
  return !auth.selfServiceRepId && can(auth, "reports", "VIEW") && can(auth, "reports", action) && def.needs.every((m) => can(auth, m, "VIEW"));
}

export function assertReport(auth: AuthContext, key: string, action: ReportAction = "VIEW"): asserts key is ReportKey {
  if (auth.selfServiceRepId) throw forbidden(SELF_SERVICE_DENIED);
  if (!can(auth, "reports", "VIEW")) throw forbidden("You do not have permission to view reports");
  if (!isReportKey(key)) throw notFound("Report");
  if (!reportAllowed(auth, key, action)) throw forbidden(`You do not have permission to ${action === "VIEW" ? "view" : action.toLowerCase()} this report`);
}

/** Names of the chosen filters, for the header of every output. */
async function describeFilters(def: ReportDef, q: ReportQuery): Promise<[string, string][]> {
  const out: [string, string][] = [];
  if (def.filters.includes("channel") && q.channel) out.push(["Channel", q.channel === "WHOLESALE" ? "Wholesale" : "Retail"]);
  if (def.filters.includes("rep") && q.repId) out.push(["SR / DSR", (await prisma.salesRepresentative.findUnique({ where: { id: q.repId }, select: { employee: { select: { name: true } } } }))?.employee.name ?? "Unknown"]);
  if (def.filters.includes("area") && q.areaId) out.push(["Area", (await prisma.area.findUnique({ where: { id: q.areaId }, select: { name: true } }))?.name ?? "Unknown"]);
  if (def.filters.includes("category") && q.categoryId) out.push(["Category", (await prisma.productCategory.findUnique({ where: { id: q.categoryId }, select: { name: true } }))?.name ?? "Unknown"]);
  if (def.filters.includes("brand") && q.brandId) out.push(["Brand", (await prisma.brand.findUnique({ where: { id: q.brandId }, select: { name: true } }))?.name ?? "Unknown"]);
  if (def.filters.includes("account") && q.accountId) out.push(["Account", (await prisma.moneyAccount.findUnique({ where: { id: q.accountId }, select: { name: true } }))?.name ?? "Unknown"]);
  if (def.filters.includes("supplier") && q.supplierId) out.push(["Supplier", (await prisma.supplier.findUnique({ where: { id: q.supplierId }, select: { companyName: true } }))?.companyName ?? "Unknown"]);
  if (def.filters.includes("commissionStatus") && q.status) out.push(["Status", STATUS_NAMES[q.status]]);
  if (def.filters.includes("event") && q.event) out.push(["Event", EVENT_LABELS[q.event]]);
  if (def.filters.includes("medium") && q.medium) out.push(["Sent by", q.medium === "SMS" ? "SMS" : "E-mail"]);
  if (def.filters.includes("messageStatus") && q.delivery) out.push(["Status", DELIVERY_NAMES[q.delivery]]);
  return out;
}

export async function runReport(auth: AuthContext, key: string, q: ReportQuery, action: ReportAction = "VIEW"): Promise<ReportTable> {
  assertReport(auth, key, action);
  const def: ReportDef = REPORT_DEFS[key];
  const [t, chosen] = await Promise.all([def.run(q), describeFilters(def, q)]);
  return { ...t, filters: [...t.filters, ...chosen] };
}

/** The report for a download: size limit (OD-29), then the audit entry. */
export async function exportReport(auth: AuthContext, key: string, q: ReportQuery, format: "csv" | "xlsx" | "pdf", meta: Meta) {
  const table = await runReport(auth, key, q, "EXPORT");
  await auditExport(auth, key, format, q, table.rows.length, meta);
  return { table, stamp: await reportStamp(auth) };
}

/** Choices for the filter boxes a report shows. */
export async function filterOptions(filters: FilterKey[]) {
  const [reps, areas, categories, brands, accounts, suppliers] = await Promise.all([
    filters.includes("rep") ? prisma.salesRepresentative.findMany({ select: { id: true, code: true, employee: { select: { name: true } } }, orderBy: { code: "asc" } }) : [],
    filters.includes("area") ? prisma.area.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }) : [],
    filters.includes("category") ? prisma.productCategory.findMany({ where: { parentId: null }, select: { id: true, name: true }, orderBy: { name: "asc" } }) : [],
    filters.includes("brand") ? prisma.brand.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }) : [],
    filters.includes("account") ? prisma.moneyAccount.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }) : [],
    filters.includes("supplier") ? prisma.supplier.findMany({ select: { id: true, companyName: true }, orderBy: { companyName: "asc" } }) : [],
  ]);
  const opt = (x: { id: string; name: string }) => ({ value: x.id, label: x.name });
  return { reps: reps.map((r) => ({ value: r.id, label: `${r.employee.name} (${r.code})` })), areas: areas.map(opt), categories: categories.map(opt), brands: brands.map(opt), accounts: accounts.map(opt), suppliers: suppliers.map((s) => ({ value: s.id, label: s.companyName })) };
}
