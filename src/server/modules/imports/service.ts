import "server-only";
import { areaNameKey } from "@/lib/areas";
import { z, type ZodType } from "zod";
import { prisma, withTx, Prisma, type Db, type Tx } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { can, type AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { postJournal, type JournalLineInput } from "../../posting/journal";
import { applyStock, planStock } from "../../posting/stock";
import { withBackdatingAudit } from "../../posting/backdating";
import { nextCode } from "../catalog/service";
import { canDecide, requestApproval } from "../approvals/service";
import { defaultWarehouse } from "../warehouse/service";
import { productSchema } from "@/lib/validation/catalog";
import { supplierSchema } from "@/lib/validation/suppliers";
import { bdMobile, costInput, moneyInput, optionalCode, optionalEmail, optionalText, qtyInput, requiredText } from "@/lib/validation/common";
import { IMPORT_SPECS, csvLine, isImportType, type ImportRow, type ImportTypeKey } from "@/lib/imports";
import { D, dec, moneyStr } from "@/lib/money";
import { isValidISODate, isoToDbDate, isoToDMY, todayISO } from "@/lib/dates";
import { parseSpreadsheet } from "./parse";

type Meta = { ip?: string | null; requestId?: string | null };
type Values = Record<string, unknown>;
interface Checked { rows: ImportRow[]; values: (Values | null)[] }
interface Stored { date: string | null; rows: ImportRow[]; unknownHeaders: string[] }

const lc = (s: string) => s.trim().toLowerCase();
/** Compare Bangladeshi mobiles by their last 11 digits (01XXXXXXXXX). */
const mobileKey = (m: string) => m.replace(/\D/g, "").slice(-11);
const signedMoney = (label: string) => z.string().trim().transform((s) => s.replace(/,/g, ""))
  .pipe(z.string().regex(/^-?\d{1,12}(\.\d{1,2})?$/, `${label}: enter an amount with up to 2 decimals`).refine((v) => Number(v) !== 0, `${label} cannot be zero`));

function header(type: ImportTypeKey, key: string) {
  return IMPORT_SPECS[type].columns.find((c) => c.key === key)?.header ?? key;
}
/** Zod issues → "Column: message" lines. */
function zodMessages(type: ImportTypeKey, err: z.ZodError, map: Record<string, string> = {}) {
  return err.issues.map((i) => {
    const k = String(i.path[0] ?? "");
    return `${header(type, map[k] ?? k)}: ${i.message}`;
  });
}
function parse<T>(type: ImportTypeKey, schema: ZodType<T>, input: unknown, map?: Record<string, string>): { ok: true; data: T } | { ok: false; messages: string[] } {
  const r = schema.safeParse(input);
  return r.success ? { ok: true, data: r.data } : { ok: false, messages: zodMessages(type, r.error, map) };
}

function result(parsed: { row: number; raw: Record<string, string> }[]) {
  const rows: ImportRow[] = parsed.map((p) => ({ row: p.row, raw: p.raw, status: "VALID", messages: [] }));
  const values: (Values | null)[] = parsed.map(() => null);
  const error = (i: number, ...m: string[]) => { rows[i].status = "ERROR"; rows[i].messages.push(...m); };
  const dup = (i: number, m: string) => { if (rows[i].status === "VALID") rows[i].status = "DUPLICATE"; rows[i].messages.push(m); };
  const note = (i: number, m: string) => { (rows[i].notes ??= []).push(m); };
  return { rows, values, error, dup, note };
}

// ───────────────────────────── Validators (one per type) ─────────────────────────────

type Parsed = { row: number; raw: Record<string, string> }[];
type Validator = (db: Db, rows: Parsed, date: string | null) => Promise<Checked>;

const categories: Validator = async (db, parsed) => {
  const r = result(parsed);
  const all = await db.productCategory.findMany({ select: { id: true, name: true, parentId: true } });
  const tops = new Map(all.filter((c) => !c.parentId).map((c) => [lc(c.name), c.id]));
  const subNames = new Set(all.filter((c) => c.parentId).map((c) => lc(c.name)));
  const childKeys = new Set(all.filter((c) => c.parentId).map((c) => `${c.parentId}|${lc(c.name)}`));
  const fileTops = new Set<string>();
  const fileChildren = new Set<string>();
  parsed.forEach(({ raw }, i) => {
    const name = (raw.name ?? "").trim();
    const parent = (raw.parent ?? "").trim();
    if (!name) return r.error(i, "Name: required");
    if (name.length > 80) return r.error(i, "Name: at most 80 characters");
    if (parent && lc(parent) === lc(name)) return r.error(i, "Parent: a category cannot be its own parent");
    if (!parent) {
      if (tops.has(lc(name))) r.dup(i, `Category "${name}" already exists`);
      else if (fileTops.has(lc(name))) r.dup(i, `"${name}" is repeated in this file`);
      else fileTops.add(lc(name));
    } else {
      const pid = tops.get(lc(parent));
      if (!pid && !fileTops.has(lc(parent))) {
        return r.error(i, subNames.has(lc(parent)) ? `Parent: "${parent}" is a subcategory; only two levels are allowed` : `Parent: category "${parent}" not found (add it above this row or create it first)`);
      }
      const key = `${lc(parent)}|${lc(name)}`;
      if (pid && childKeys.has(`${pid}|${lc(name)}`)) r.dup(i, `"${name}" already exists under "${parent}"`);
      else if (fileChildren.has(key)) r.dup(i, `"${name}" under "${parent}" is repeated in this file`);
      else fileChildren.add(key);
    }
    if (r.rows[i].status === "VALID") r.values[i] = { name, parent: parent || null };
  });
  return r;
};

const products: Validator = async (db, parsed) => {
  const r = result(parsed);
  const up = (s?: string) => (s ?? "").trim().toUpperCase();
  const [cats, units, brands] = await Promise.all([
    db.productCategory.findMany({ where: { status: "ACTIVE" }, select: { id: true, name: true, parentId: true } }),
    db.unit.findMany({ where: { status: "ACTIVE" } }),
    db.brand.findMany({ select: { id: true, name: true } }),
  ]);
  const codes = parsed.map((p) => up(p.raw.code)).filter(Boolean);
  const skus = parsed.map((p) => up(p.raw.sku)).filter(Boolean);
  const barcodes = parsed.map((p) => (p.raw.barcode ?? "").trim()).filter(Boolean);
  const names = parsed.map((p) => (p.raw.name ?? "").trim()).filter(Boolean);
  const taken = await db.product.findMany({
    where: { OR: [{ code: { in: codes } }, { sku: { in: skus } }, { barcode: { in: barcodes } }, { name: { in: names, mode: "insensitive" } }] },
    select: { code: true, sku: true, barcode: true, name: true, categoryId: true },
  });
  const dbCode = new Set(taken.map((t) => t.code));
  const dbSku = new Set(taken.map((t) => t.sku).filter(Boolean));
  const dbBarcode = new Set(taken.map((t) => t.barcode).filter(Boolean));
  const dbName = new Set(taken.map((t) => `${t.categoryId}|${lc(t.name)}`));
  const brandBy = new Map(brands.map((b) => [lc(b.name), b.id]));
  const seen = { code: new Set<string>(), sku: new Set<string>(), barcode: new Set<string>(), name: new Set<string>() };

  parsed.forEach(({ raw }, i) => {
    const msgs: string[] = [];
    const cat = raw.category ? cats.find((c) => !c.parentId && lc(c.name) === lc(raw.category)) : undefined;
    if (!raw.category?.trim()) msgs.push("Category: required");
    else if (!cat) msgs.push(`Category: "${raw.category}" not found`);
    let subId: string | null = null;
    if (cat && raw.subcategory?.trim()) {
      const sub = cats.find((c) => c.parentId === cat.id && lc(c.name) === lc(raw.subcategory));
      if (!sub) msgs.push(`Subcategory: "${raw.subcategory}" not found under "${cat.name}"`);
      else subId = sub.id;
    }
    const unit = raw.unit?.trim() ? units.find((u) => lc(u.name) === lc(raw.unit) || lc(u.shortName) === lc(raw.unit)) : undefined;
    if (!raw.unit?.trim()) msgs.push("Unit: required");
    else if (!unit) msgs.push(`Unit: "${raw.unit}" not found`);
    const brandName = (raw.brand ?? "").trim();
    if (brandName.length > 80) msgs.push("Brand: at most 80 characters");
    const p = parse("PRODUCTS", productSchema, {
      code: raw.code, sku: raw.sku, barcode: raw.barcode, name: raw.name, description: raw.description,
      categoryId: cat?.id ?? "x", subcategoryId: subId, brandId: null, unitId: unit?.id ?? "x",
      purchasePrice: raw.purchasePrice, wholesalePrice: raw.wholesalePrice, retailPrice: raw.retailPrice, minStock: raw.minStock || "0",
    });
    if (!p.ok) msgs.push(...p.messages);
    if (p.ok && unit && !unit.allowDecimal && !dec(p.data.minStock).isInteger()) msgs.push(`Min Stock: ${unit.name} must be a whole number`);
    if (msgs.length) return r.error(i, ...msgs);
    if (!p.ok) return;
    const v = p.data;
    if (v.code && (dbCode.has(v.code) || seen.code.has(v.code))) r.dup(i, `Code ${v.code} ${dbCode.has(v.code) ? "already exists" : "is repeated in this file"}`);
    if (v.sku && (dbSku.has(v.sku) || seen.sku.has(v.sku))) r.dup(i, `SKU ${v.sku} ${dbSku.has(v.sku) ? "already exists" : "is repeated in this file"}`);
    if (v.barcode && (dbBarcode.has(v.barcode) || seen.barcode.has(v.barcode))) r.dup(i, `Barcode ${v.barcode} ${dbBarcode.has(v.barcode) ? "already exists" : "is repeated in this file"}`);
    const nk = `${v.categoryId}|${lc(v.name)}`;
    if (dbName.has(nk) || seen.name.has(nk)) r.dup(i, `"${v.name}" ${dbName.has(nk) ? "already exists" : "is repeated"} in category ${cat!.name}`);
    if (r.rows[i].status !== "VALID") return;
    if (v.code) seen.code.add(v.code);
    if (v.sku) seen.sku.add(v.sku);
    if (v.barcode) seen.barcode.add(v.barcode);
    seen.name.add(nk);
    if (brandName && !brandBy.has(lc(brandName))) r.note(i, `New brand "${brandName}" will be created`);
    r.values[i] = { ...v, brandName: brandName || null };
  });
  return r;
};

const parties = (kind: "supplier" | "customer"): Validator => async (db, parsed) => {
  const type: ImportTypeKey = kind === "supplier" ? "SUPPLIERS" : "CUSTOMERS";
  const r = result(parsed);
  const existing = kind === "supplier"
    ? await db.supplier.findMany({ select: { code: true, mobile: true } })
    : await db.customer.findMany({ where: { isWalkIn: false }, select: { code: true, mobile: true } });
  const dbCode = new Set(existing.map((e) => e.code));
  const dbMobile = new Set(existing.map((e) => mobileKey(e.mobile)));
  // Phase 5 (P5-Q3): a customer's area text that names an active managed area (ignoring case and spacing) takes
  // that area; any other text is kept as the Phase 3 free-text area, as before.
  const areas = kind === "customer" ? new Map((await db.area.findMany({ where: { status: "ACTIVE" }, select: { id: true, name: true, nameKey: true } })).map((a) => [a.nameKey, a])) : new Map<string, { id: string; name: string }>();
  const seenCode = new Set<string>();
  const seenMobile = new Set<string>();
  const enumOr = <T extends string>(vals: readonly T[], label: string) => z.preprocess(
    (v) => (typeof v === "string" && v.trim() ? v.trim().toUpperCase() : undefined),
    z.enum(vals as [T, ...T[]], { error: `${label}: use ${vals.join(", ")}` }).optional(),
  );
  const customerSchema = z.object({
    code: optionalCode, name: requiredText("Name", 150), businessName: optionalText(150), mobile: bdMobile, email: optionalEmail,
    address: optionalText(300), area: optionalText(100),
    type: enumOr(["WHOLESALE", "RETAIL", "BOTH"] as const, "Type"), priceTier: enumOr(["WHOLESALE", "RETAIL"] as const, "Price Tier"),
    creditLimit: z.preprocess((v) => (v === "" || v === undefined ? "0" : v), moneyInput("Credit limit")),
  });
  parsed.forEach(({ raw }, i) => {
    const p = kind === "supplier" ? parse(type, supplierSchema, { ...raw, status: "ACTIVE" }) : parse(type, customerSchema, raw);
    if (!p.ok) return r.error(i, ...p.messages);
    const v = p.data as Values & { code: string | null; mobile: string };
    const mk = mobileKey(v.mobile);
    if (v.code && (dbCode.has(v.code) || seenCode.has(v.code))) r.dup(i, `Code ${v.code} ${dbCode.has(v.code) ? "already exists" : "is repeated in this file"}`);
    if (dbMobile.has(mk)) r.dup(i, `A ${kind} with mobile ${v.mobile} already exists`);
    else if (seenMobile.has(mk)) r.dup(i, `Mobile ${v.mobile} is repeated in this file`);
    if (r.rows[i].status !== "VALID") return;
    if (v.code) seenCode.add(v.code);
    seenMobile.add(mk);
    if (kind === "customer") {
      const t = (v.type as string | undefined) ?? "RETAIL";
      const { priceTier, ...rest } = v;
      const managed = typeof rest.area === "string" ? areas.get(areaNameKey(rest.area)) : undefined;
      r.values[i] = { ...rest, ...(managed ? { area: managed.name, areaId: managed.id } : {}), type: t, defaultTier: (priceTier as string | undefined) ?? (t === "WHOLESALE" ? "WHOLESALE" : "RETAIL") };
    } else r.values[i] = v;
  });
  return r;
};

const openingStock: Validator = async (db, parsed) => {
  const r = result(parsed);
  const codes = [...new Set(parsed.map((p) => (p.raw.productCode ?? "").trim().toUpperCase()).filter(Boolean))];
  const found = await db.product.findMany({ where: { code: { in: codes, mode: "insensitive" } }, select: { id: true, code: true, name: true, status: true, unit: { select: { name: true, allowDecimal: true } } } });
  const by = new Map(found.map((p) => [p.code.toUpperCase(), p]));
  const moved = new Set((await db.stockMovement.findMany({ where: { productId: { in: found.map((f) => f.id) } }, distinct: ["productId"], select: { productId: true } })).map((m) => m.productId));
  const seen = new Set<string>();
  const schema = z.object({ productCode: requiredText("Product code", 30), qty: qtyInput("Quantity"), unitCost: costInput("Unit cost", { positive: true }) });
  parsed.forEach(({ raw }, i) => {
    const p = parse("OPENING_STOCK", schema, raw);
    if (!p.ok) return r.error(i, ...p.messages);
    const prod = by.get(p.data.productCode.toUpperCase());
    if (!prod) return r.error(i, `Product Code: ${p.data.productCode} not found`);
    if (prod.status !== "ACTIVE") return r.error(i, `${prod.name} is inactive`);
    if (!prod.unit.allowDecimal && !dec(p.data.qty).isInteger()) return r.error(i, `Quantity: ${prod.unit.name} must be a whole number`);
    if (moved.has(prod.id)) return r.error(i, `${prod.name} already has stock history; use a stock adjustment instead`);
    if (seen.has(prod.id)) return r.dup(i, `${prod.code} is repeated in this file`);
    seen.add(prod.id);
    r.values[i] = { productId: prod.id, name: prod.name, qty: p.data.qty, unitCost: p.data.unitCost, value: moneyStr(dec(p.data.qty).times(dec(p.data.unitCost))) };
  });
  return r;
};

const openingBalances = (kind: "customer" | "supplier"): Validator => async (db, parsed) => {
  const type: ImportTypeKey = kind === "customer" ? "CUSTOMER_OPENING_BALANCES" : "SUPPLIER_OPENING_BALANCES";
  const r = result(parsed);
  const codes = [...new Set(parsed.map((p) => (p.raw.code ?? "").trim().toUpperCase()).filter(Boolean))];
  const found = kind === "customer"
    ? (await db.customer.findMany({ where: { code: { in: codes, mode: "insensitive" } }, select: { id: true, code: true, name: true, isWalkIn: true } })).map((c) => ({ ...c, label: c.name }))
    : (await db.supplier.findMany({ where: { code: { in: codes, mode: "insensitive" } }, select: { id: true, code: true, companyName: true } })).map((s) => ({ ...s, label: s.companyName, isWalkIn: false }));
  const by = new Map(found.map((f) => [f.code.toUpperCase(), f]));
  const ids = found.map((f) => f.id);
  const had = await db.journalLine.findMany({
    where: { journalEntry: { source: "OPENING_BALANCE", status: "POSTED", reversalOfId: null }, ...(kind === "customer" ? { customerId: { in: ids } } : { supplierId: { in: ids } }) },
    select: { customerId: true, supplierId: true },
  });
  const hasOpening = new Set(had.map((h) => (kind === "customer" ? h.customerId : h.supplierId)));
  const seen = new Set<string>();
  const schema = z.object({ code: requiredText("Code", 30), amount: signedMoney("Amount") });
  parsed.forEach(({ raw }, i) => {
    const p = parse(type, schema, raw);
    if (!p.ok) return r.error(i, ...p.messages);
    const party = by.get(p.data.code.toUpperCase());
    if (!party) return r.error(i, `${header(type, "code")}: ${p.data.code} not found`);
    if (party.isWalkIn) return r.error(i, "The walk-in customer cannot carry a balance");
    if (hasOpening.has(party.id)) return r.dup(i, `${party.label} already has an opening balance`);
    if (seen.has(party.id)) return r.dup(i, `${party.code} is repeated in this file`);
    seen.add(party.id);
    r.values[i] = { partyId: party.id, label: party.label, amount: moneyStr(p.data.amount) };
  });
  return r;
};

/**
 * Cash & bank opening balances. One row per money account: an existing account (matched by name) or
 * a new bank / mobile-banking account, which is created on approval. An account can receive an opening
 * balance once (a reversed one does not count), and not after money has already moved through it.
 */
const KINDS = ["CASH", "BANK", "MOBILE_BANKING"] as const;
const moneyOpening: Validator = async (db, parsed, date) => {
  const type: ImportTypeKey = "MONEY_ACCOUNT_OPENING_BALANCES";
  const r = result(parsed);
  const accounts = await db.moneyAccount.findMany({ select: { id: true, name: true, kind: true, isActive: true, coaId: true, bankName: true, accountNumber: true } });
  const byName = new Map(accounts.map((a) => [lc(a.name), a]));
  const coaIds = accounts.map((a) => a.coaId);
  const opened = new Set((await db.journalLine.findMany({
    where: { accountId: { in: coaIds }, journalEntry: { source: "OPENING_BALANCE", status: "POSTED", reversalOfId: null } },
    distinct: ["accountId"], select: { accountId: true },
  })).map((l) => l.accountId));
  const earlier = new Set(date ? (await db.journalLine.findMany({
    where: { accountId: { in: coaIds }, journalEntry: { source: { not: "OPENING_BALANCE" }, date: { lt: isoToDbDate(date) } } },
    distinct: ["accountId"], select: { accountId: true },
  })).map((l) => l.accountId) : []);
  const numberKey = (bank: string | null | undefined, no: string | null | undefined) => (bank && no ? `${lc(bank)}|${no.replace(/[\s-]/g, "")}` : null);
  const dbNumbers = new Set(accounts.map((a) => numberKey(a.bankName, a.accountNumber)).filter(Boolean));
  const seenName = new Set<string>();
  const seenNumber = new Set<string>();
  const schema = z.object({
    name: requiredText("Account name", 100),
    type: z.preprocess((v) => (typeof v === "string" && v.trim() ? v.trim().toUpperCase().replace(/[\s-]+/g, "_") : undefined),
      z.enum(KINDS, { error: `Type: use ${KINDS.join(", ")}` }).optional()),
    bankName: optionalText(100), accountNumber: optionalText(50), branch: optionalText(100),
    amount: signedMoney("Opening balance"),
  });
  parsed.forEach(({ raw }, i) => {
    const p = parse(type, schema, raw);
    if (!p.ok) return r.error(i, ...p.messages);
    const v = p.data;
    if (dec(v.amount).lt(0)) return r.error(i, "Opening Balance: must be more than zero (an account cannot start below zero)");
    const existing = byName.get(lc(v.name));
    if (existing) {
      if (!existing.isActive) return r.error(i, `${existing.name} is inactive`);
      if (v.type && v.type !== existing.kind) return r.error(i, `Type: ${existing.name} is a ${existing.kind} account`);
      if (opened.has(existing.coaId)) return r.dup(i, `${existing.name} already has an opening balance`);
      if (earlier.has(existing.coaId)) return r.error(i, `${existing.name} already has transactions before ${isoToDMY(date!)}; use an opening date on or before its first transaction`);
    } else {
      if (!v.type) return r.error(i, `Type: "${v.name}" is not an existing account; give BANK or MOBILE_BANKING to create it`);
      if (v.type === "CASH") return r.error(i, `Type: "${v.name}" does not exist. Use the existing cash account (Cash in Hand); more cash accounts come with account management (Phase 4)`);
      if (!v.bankName) return r.error(i, `Bank / Provider: required for a new ${v.type === "BANK" ? "bank" : "mobile-banking"} account`);
      if (!v.accountNumber) return r.error(i, "Account Number: required for a new account");
    }
    const nk = existing ? null : numberKey(v.bankName, v.accountNumber);
    if (seenName.has(lc(v.name))) return r.dup(i, `"${v.name}" is repeated in this file`);
    if (nk && dbNumbers.has(nk)) return r.dup(i, `${v.bankName} account ${v.accountNumber} already exists under another name`);
    if (nk && seenNumber.has(nk)) return r.dup(i, `${v.bankName} account ${v.accountNumber} is repeated in this file`);
    seenName.add(lc(v.name));
    if (nk) seenNumber.add(nk);
    if (!existing) r.note(i, `New ${v.type === "BANK" ? "bank" : "mobile-banking"} account "${v.name}" will be created`);
    r.values[i] = existing
      ? { moneyAccountId: existing.id, coaId: existing.coaId, name: existing.name, amount: moneyStr(dec(v.amount)) }
      : { moneyAccountId: null, name: v.name, kind: v.type, bankName: v.bankName, accountNumber: v.accountNumber, branch: v.branch, amount: moneyStr(dec(v.amount)) };
  });
  return r;
};

const VALIDATORS: Record<ImportTypeKey, Validator> = {
  PRODUCT_CATEGORIES: categories,
  PRODUCTS: products,
  SUPPLIERS: parties("supplier"),
  CUSTOMERS: parties("customer"),
  OPENING_STOCK: openingStock,
  CUSTOMER_OPENING_BALANCES: openingBalances("customer"),
  SUPPLIER_OPENING_BALANCES: openingBalances("supplier"),
  MONEY_ACCOUNT_OPENING_BALANCES: moneyOpening,
};

// ───────────────────────────── Upload & preview ─────────────────────────────

function checkDate(type: ImportTypeKey, date: string | null | undefined) {
  if (!IMPORT_SPECS[type].needsDate) return null;
  if (!date || !isValidISODate(date)) throw new AppError("VALIDATION_ERROR", "Choose the opening date", { fieldErrors: { date: ["Choose the opening date"] } });
  if (date > todayISO()) throw new AppError("VALIDATION_ERROR", "The opening date cannot be in the future", { fieldErrors: { date: ["Cannot be in the future"] } });
  return date;
}

function counts(rows: ImportRow[]) {
  return {
    totalRows: rows.length,
    validRows: rows.filter((r) => r.status === "VALID").length,
    errorRows: rows.filter((r) => r.status === "ERROR").length,
    duplicateRows: rows.filter((r) => r.status === "DUPLICATE").length,
  };
}

export async function uploadImport(actor: AuthContext, args: { type: string; date?: string | null; fileName: string; buf: Buffer }, meta: Meta) {
  if (!isImportType(args.type)) throw new AppError("VALIDATION_ERROR", "Choose what to import", { fieldErrors: { type: ["Choose what to import"] } });
  const type = args.type;
  const date = checkDate(type, args.date);
  const fileName = args.fileName.replace(/[^\w.\- ()]/g, "_").slice(0, 120) || "upload";
  const sheet = await parseSpreadsheet(type, fileName, args.buf);
  const checked = await VALIDATORS[type](prisma, sheet.rows, date);
  const c = counts(checked.rows);
  const stored: Stored = { date, rows: checked.rows, unknownHeaders: sheet.unknownHeaders };
  const errors = checked.rows.filter((r) => r.status !== "VALID").map((r) => ({ row: r.row, status: r.status, message: r.messages.join("; ") }));
  return withTx(async (tx) => {
    const job = await tx.importJob.create({
      data: { type, fileName, status: c.validRows ? "VALIDATED" : "FAILED", ...c, rows: stored as unknown as Prisma.InputJsonValue, errors, createdById: actor.user.id },
    });
    await audit(tx, { userId: actor.user.id, action: "IMPORT_UPLOAD", entity: "ImportJob", entityId: job.id, after: { type, fileName, date, ...c }, ...meta });
    return { id: job.id, status: job.status, ...c };
  });
}

export async function listImports(q: ListQuery & { type?: string; status?: string }) {
  const where: Prisma.ImportJobWhereInput = {
    ...(q.type && isImportType(q.type) ? { type: q.type } : {}),
    ...(q.status ? { status: q.status as never } : {}),
    ...(q.search ? { fileName: { contains: q.search, mode: "insensitive" } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.importJob.findMany({
      where, omit: { rows: true, errors: true }, include: { createdBy: { select: { fullName: true } } },
      orderBy: { createdAt: "desc" }, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
    }),
    prisma.importJob.count({ where }),
  ]);
  return { rows, total };
}

export async function getImport(id: string) {
  const job = await prisma.importJob.findUnique({ where: { id }, include: { createdBy: { select: { fullName: true } } } });
  if (!job) throw notFound("Import");
  const stored = (job.rows ?? { date: null, rows: [], unknownHeaders: [] }) as unknown as Stored;
  const je = await prisma.journalEntry.findFirst({ where: { source: "OPENING_BALANCE", sourceId: id }, select: { id: true, entryNo: true } });
  const approvals = await prisma.approvalRequest.findMany({
    where: { entity: "ImportJob", entityId: id }, orderBy: { createdAt: "desc" },
    include: { requestedBy: { select: { fullName: true } }, decidedBy: { select: { fullName: true } } },
  });
  const { rows: _r, errors: _e, ...rest } = job;
  return { ...rest, date: stored.date, rows: stored.rows, unknownHeaders: stored.unknownHeaders, journalEntry: je, approvals };
}

/** CSV of the rows that will not be imported, with the reason, in the template's column order. */
export async function errorReport(id: string) {
  const job = await getImport(id);
  const cols = IMPORT_SPECS[job.type as ImportTypeKey].columns;
  const lines = [csvLine(["Row", "Status", "Problem", ...cols.map((c) => c.header)])];
  for (const r of job.rows.filter((x) => x.status !== "VALID")) lines.push(csvLine([r.row, r.status, r.messages.join("; "), ...cols.map((c) => r.raw[c.key] ?? "")]));
  return { fileName: `${job.type.toLowerCase()}-problems-${job.id.slice(-6)}.csv`, csv: "﻿" + lines.join("\r\n") + "\r\n" };
}

export function templateCsv(type: string) {
  if (!isImportType(type)) throw notFound("Template");
  return { fileName: `${type.toLowerCase()}-template.csv`, csv: "﻿" + csvLine(IMPORT_SPECS[type].columns.map((c) => c.header)) + "\r\n" };
}

export async function cancelImport(actor: AuthContext, id: string, meta: Meta) {
  return withTx(async (tx) => {
    const job = await lockJob(tx, id);
    if (job.status === "COMMITTED") throw rule("This import is already committed; correct the data in the relevant screens");
    if (job.status === "CANCELLED") return { id, status: "CANCELLED" };
    await tx.importJob.update({ where: { id }, data: { status: "CANCELLED" } });
    await tx.approvalRequest.updateMany({ where: { entity: "ImportJob", entityId: id, status: "PENDING" }, data: { status: "CANCELLED", decisionNote: "Import cancelled" } });
    await audit(tx, { userId: actor.user.id, action: "IMPORT_CANCEL", entity: "ImportJob", entityId: id, ...meta });
    return { id, status: "CANCELLED" };
  });
}

async function lockJob(tx: Tx, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "import_jobs" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw notFound("Import");
  return tx.importJob.findUniqueOrThrow({ where: { id } });
}

// ───────────────────────────── Commit ─────────────────────────────

/**
 * Import the valid rows in one transaction (all or nothing). The file is validated again against
 * the current data: if anything changed since the preview, nothing is imported and the user is
 * asked to upload again, so what was previewed is exactly what gets saved.
 */
export async function commitImport(actor: AuthContext, id: string, meta: Meta) {
  return withBackdatingAudit(actor, { entity: "ImportJob", entityId: id }, meta, () => withTx(async (tx) => {
    const job = await lockJob(tx, id);
    if (IMPORT_SPECS[job.type as ImportTypeKey].requiresApproval) throw rule("This import is posted only when a second person approves it. Submit it for approval.");
    return commitLocked(tx, actor, job, meta);
  }, { timeout: 120_000 }));
}

async function commitLocked(tx: Tx, actor: AuthContext, job: Awaited<ReturnType<typeof lockJob>>, meta: Meta) {
  const id = job.id;
  {
    if (job.status !== "VALIDATED") throw rule(job.status === "COMMITTED" ? "This import is already committed" : `This import is ${job.status.toLowerCase()}; upload the file again`);
    const type = job.type as ImportTypeKey;
    // One import of a kind at a time, so duplicate detection cannot race.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`import:${type}`}))`;
    const stored = job.rows as unknown as Stored;
    const again = await VALIDATORS[type](tx, stored.rows.map((r) => ({ row: r.row, raw: r.raw })), stored.date);
    const changed = again.rows.some((r, i) => (r.status === "VALID") !== (stored.rows[i].status === "VALID"));
    if (changed) throw rule("The data changed since this file was checked (another user may have added the same records). Upload the file again to re-check it.");
    const values = again.values.filter((v): v is Values => v !== null);
    if (!values.length) throw rule("There are no valid rows to import");

    const created = await COMMITTERS[type](tx, actor, job.id, values, stored.date);
    await tx.importJob.update({ where: { id }, data: { status: "COMMITTED", committedAt: new Date() } });
    await audit(tx, { userId: actor.user.id, action: "IMPORT_COMMIT", entity: "ImportJob", entityId: id, after: { type, imported: values.length, ...created }, ...meta });
    return { id, status: "COMMITTED" as const, imported: values.length, ...created };
  }
}

// ───────────────────────────── Approval (maker-checker) ─────────────────────────────

/** What the approver is asked to post: rows and their total value (stock value, or net balance). */
function postingTotal(values: Values[]) {
  return values.reduce((s, v) => s.plus(dec(((v.value ?? v.amount ?? "0") as string))), new D(0));
}

/**
 * The uploader (or another importer) asks for approval of a checked opening import. The file is
 * validated again first, so the request describes exactly what would post now. Nothing posts yet.
 */
export async function submitImport(actor: AuthContext, id: string, meta: Meta) {
  const job = await prisma.importJob.findUnique({ where: { id } });
  if (!job) throw notFound("Import");
  const type = job.type as ImportTypeKey;
  const spec = IMPORT_SPECS[type];
  if (!spec.requiresApproval) throw rule("This import does not need approval; import it directly");
  if (job.status !== "VALIDATED") throw rule(`This import is ${job.status.toLowerCase()}`);
  const stored = job.rows as unknown as Stored;
  const again = await VALIDATORS[type](prisma, stored.rows.map((r) => ({ row: r.row, raw: r.raw })), stored.date);
  if (again.rows.some((r, i) => (r.status === "VALID") !== (stored.rows[i].status === "VALID"))) {
    throw rule("The data changed since this file was checked (another user may have added the same records). Upload the file again to re-check it.");
  }
  const values = again.values.filter((v): v is Values => v !== null);
  const total = moneyStr(postingTotal(values));
  const what = type === "OPENING_STOCK" ? `${values.length} product(s), value ৳ ${total}` : `${values.length} row(s), net ৳ ${total}`;
  const req = await requestApproval(actor, {
    type: "OPENING_BALANCE_IMPORT", entity: "ImportJob", entityId: id,
    reason: `${spec.label} as of ${isoToDMY(stored.date!)}: ${what} (file ${job.fileName})`,
    payload: { importType: type, date: stored.date, validRows: values.length, total },
  }, meta);
  return { id, status: "PENDING_APPROVAL" as const, approvalId: req.id };
}

/**
 * The checker approves (the file is checked again and posted in the same transaction, so an approved
 * import is always posted) or rejects (the import is cancelled; a corrected file is uploaded again).
 * Neither the uploader nor the requester may decide, and the approver needs accounting approval rights.
 */
export async function decideImport(actor: AuthContext, id: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  return withTx(async (tx) => {
    const job = await lockJob(tx, id);
    const req = await tx.approvalRequest.findFirst({ where: { entity: "ImportJob", entityId: id, status: "PENDING" } });
    if (!req) throw rule("This import has no pending approval request. Submit it first.");
    await tx.$queryRaw`SELECT "id" FROM "approval_requests" WHERE "id" = ${req.id} FOR UPDATE`;
    if (job.createdById === actor.user.id || req.requestedById === actor.user.id) throw forbidden("You cannot approve or reject an import you uploaded or submitted");
    if (!canDecide(actor, req.type)) throw forbidden("Opening balances need an approver with accounting approval rights");
    if (decision === "REJECTED" && !note?.trim()) throw new AppError("VALIDATION_ERROR", "Give a reason for the rejection", { fieldErrors: { note: ["Required when rejecting"] } });

    let posted: Record<string, unknown> | null = null;
    if (decision === "APPROVED") posted = await commitLocked(tx, actor, job, meta);
    else await tx.importJob.update({ where: { id }, data: { status: "CANCELLED" } });

    await tx.approvalRequest.update({ where: { id: req.id }, data: { status: decision, decidedById: actor.user.id, decidedAt: new Date(), decisionNote: note?.trim() || null } });
    await audit(tx, { userId: actor.user.id, action: decision === "APPROVED" ? "APPROVE" : "REJECT", entity: "ImportJob", entityId: id, after: { decision, note, type: job.type, ...(posted ?? {}) }, ...meta });
    await tx.notification.create({
      data: {
        userId: req.requestedById, type: "APPROVAL_DECIDED",
        title: `${IMPORT_SPECS[job.type as ImportTypeKey].label} ${decision === "APPROVED" ? "approved and posted" : "rejected"}`,
        body: note?.trim() || req.reason, link: `/products/import/${id}`,
      },
    });
    return { id, status: decision === "APPROVED" ? ("COMMITTED" as const) : ("CANCELLED" as const), ...(posted ?? {}) };
  }, { timeout: 120_000 });
}

/** Who may see the approve / reject buttons for this import (the server checks again). */
export function mayDecideImport(actor: AuthContext, job: { createdById: string }, req: { requestedById: string; type: "OPENING_BALANCE_IMPORT" }) {
  return job.createdById !== actor.user.id && req.requestedById !== actor.user.id && canDecide(actor, req.type) && can(actor, "approvals", "APPROVE");
}

type Committer = (tx: Tx, actor: AuthContext, jobId: string, values: Values[], date: string | null) => Promise<Record<string, unknown>>;

const COMMITTERS: Record<ImportTypeKey, Committer> = {
  async PRODUCT_CATEGORIES(tx, _a, _j, values) {
    const tops = new Map((await tx.productCategory.findMany({ where: { parentId: null }, select: { id: true, name: true } })).map((c) => [lc(c.name), c.id]));
    for (const v of values.filter((x) => !x.parent)) tops.set(lc(v.name as string), (await tx.productCategory.create({ data: { name: v.name as string } })).id);
    for (const v of values.filter((x) => x.parent)) await tx.productCategory.create({ data: { name: v.name as string, parentId: tops.get(lc(v.parent as string))! } });
    return {};
  },
  async PRODUCTS(tx, _a, _j, values) {
    const brands = new Map((await tx.brand.findMany({ select: { id: true, name: true } })).map((b) => [lc(b.name), b.id]));
    let newBrands = 0;
    for (const v of values) {
      let brandId: string | null = null;
      const bn = v.brandName as string | null;
      if (bn) {
        brandId = brands.get(lc(bn)) ?? null;
        if (!brandId) { brandId = (await tx.brand.create({ data: { name: bn } })).id; brands.set(lc(bn), brandId); newBrands++; }
      }
      const code = (v.code as string | null) ?? (await nextCode(tx, "product_code_seq", "P", async (c) => !!(await tx.product.findUnique({ where: { code: c }, select: { id: true } }))));
      const { brandName: _b, code: _c, status: _s, ...data } = v as Values & { status: string };
      await tx.product.create({ data: { ...(data as Omit<Prisma.ProductUncheckedCreateInput, "code">), code, brandId } });
    }
    return { newBrands };
  },
  async SUPPLIERS(tx, _a, _j, values) {
    for (const v of values) {
      const code = (v.code as string | null) ?? (await nextCode(tx, "supplier_code_seq", "S", async (c) => !!(await tx.supplier.findUnique({ where: { code: c }, select: { id: true } }))));
      const { code: _c, status: _s, ...data } = v;
      await tx.supplier.create({ data: { ...(data as Omit<Prisma.SupplierUncheckedCreateInput, "code">), code } });
    }
    return {};
  },
  async CUSTOMERS(tx, _a, _j, values) {
    for (const v of values) {
      const code = (v.code as string | null) ?? (await nextCode(tx, "customer_code_seq", "C", async (c) => !!(await tx.customer.findUnique({ where: { code: c }, select: { id: true } }))));
      const { code: _c, ...data } = v;
      await tx.customer.create({ data: { ...(data as Omit<Prisma.CustomerUncheckedCreateInput, "code">), code } });
    }
    return {};
  },
  async OPENING_STOCK(tx, actor, jobId, values, date) {
    const wh = await defaultWarehouse();
    const plan = await planStock(tx, {
      warehouseId: wh.id, date: date!, type: "OPENING", sourceType: "OPENING_STOCK", sourceId: jobId, userId: actor.user.id,
      lines: values.map((v) => ({ productId: v.productId as string, qty: v.qty as string, value: v.value as string })),
    });
    const je = await postJournal(tx, {
      date: date!, source: "OPENING_BALANCE", sourceId: jobId, userId: actor.user.id, narration: `Opening stock (${values.length} products)`,
      lines: [{ account: { key: "INVENTORY" }, debit: plan.totalValue, memo: "Opening stock" }, { account: { key: "OPENING_EQUITY" }, credit: plan.totalValue, memo: "Opening stock" }],
    });
    await applyStock(tx, plan, je.id);
    return { value: moneyStr(plan.totalValue), journalEntryNo: je.entryNo };
  },
  MONEY_ACCOUNT_OPENING_BALANCES: (tx, actor, jobId, values, date) => postMoneyOpening(tx, actor, jobId, values, date!),
  CUSTOMER_OPENING_BALANCES: (tx, actor, jobId, values, date) => postOpeningBalances(tx, actor, jobId, values, date!, "customer"),
  SUPPLIER_OPENING_BALANCES: (tx, actor, jobId, values, date) => postOpeningBalances(tx, actor, jobId, values, date!, "supplier"),
};

/**
 * Customer: + Dr Accounts Receivable (owes us) / − Cr AR (advance).
 * Supplier: + Cr Accounts Payable (we owe) / − Dr AP (advance paid).
 * The net goes to Opening Balance Equity.
 */
async function postOpeningBalances(tx: Tx, actor: AuthContext, jobId: string, values: Values[], date: string, kind: "customer" | "supplier") {
  const lines: JournalLineInput[] = [];
  let net = new D(0); // + = debit side total
  for (const v of values) {
    const amt = dec(v.amount as string);
    const party = kind === "customer" ? { customerId: v.partyId as string } : { supplierId: v.partyId as string };
    const debit = kind === "customer" ? amt.gt(0) : amt.lt(0);
    lines.push({ account: { key: kind === "customer" ? "AR" : "AP" }, ...(debit ? { debit: amt.abs() } : { credit: amt.abs() }), ...party, memo: "Opening balance" });
    net = debit ? net.plus(amt.abs()) : net.minus(amt.abs());
  }
  if (net.gt(0)) lines.push({ account: { key: "OPENING_EQUITY" }, credit: net, memo: "Opening balances" });
  if (net.lt(0)) lines.push({ account: { key: "OPENING_EQUITY" }, debit: net.abs(), memo: "Opening balances" });
  const je = await postJournal(tx, { date, source: "OPENING_BALANCE", sourceId: jobId, userId: actor.user.id, narration: `${kind === "customer" ? "Customer" : "Supplier"} opening balances (${values.length})`, lines });
  for (const v of values) {
    const data = { openingBalance: v.amount as string, openingBalanceDate: isoToDbDate(date) };
    if (kind === "customer") await tx.customer.update({ where: { id: v.partyId as string }, data });
    else await tx.supplier.update({ where: { id: v.partyId as string }, data });
  }
  return { journalEntryNo: je.entryNo, total: moneyStr(values.reduce((s, v) => s.plus(dec(v.amount as string)), new D(0))) };
}

/**
 * Dr each money account / Cr Opening Balance Equity, in one journal entry. New bank and mobile-banking
 * accounts get their own ledger account under "Bank Accounts" (1120) or "Mobile Banking" (1130).
 * The balance is never stored on the account: it is always the sum of its journal lines.
 */
async function postMoneyOpening(tx: Tx, actor: AuthContext, jobId: string, values: Values[], date: string) {
  const lines: JournalLineInput[] = [];
  let total = new D(0);
  const created: string[] = [];
  for (const v of values) {
    let coaId = v.coaId as string | undefined;
    if (!v.moneyAccountId) {
      const parentCode = v.kind === "BANK" ? "1120" : "1130";
      const parent = await tx.chartOfAccount.findUniqueOrThrow({ where: { code: parentCode } });
      await tx.$queryRaw`SELECT "id" FROM "chart_of_accounts" WHERE "id" = ${parent.id} FOR UPDATE`;
      const kids = await tx.chartOfAccount.findMany({ where: { parentId: parent.id }, select: { code: true } });
      const next = kids.map((k) => Number(k.code.slice(parentCode.length)) || 0).reduce((a, b) => Math.max(a, b), 0) + 1;
      const coa = await tx.chartOfAccount.create({
        data: { code: `${parentCode}${String(next).padStart(2, "0")}`, name: v.name as string, type: "ASSET", normalBalance: "DEBIT", parentId: parent.id },
      });
      await tx.moneyAccount.create({
        data: { name: v.name as string, kind: v.kind as "BANK" | "MOBILE_BANKING", coaId: coa.id, bankName: v.bankName as string, accountNumber: v.accountNumber as string, branch: (v.branch as string | null) ?? null },
      });
      coaId = coa.id;
      created.push(v.name as string);
    }
    const amt = dec(v.amount as string);
    lines.push({ account: { id: coaId! }, debit: amt, memo: `Opening balance ${v.name as string}` });
    total = total.plus(amt);
  }
  lines.push({ account: { key: "OPENING_EQUITY" }, credit: total, memo: "Cash & bank opening balances" });
  const je = await postJournal(tx, { date, source: "OPENING_BALANCE", sourceId: jobId, userId: actor.user.id, narration: `Cash & bank opening balances (${values.length})`, lines });
  return { journalEntryNo: je.entryNo, total: moneyStr(total), newAccounts: created };
}
