import "server-only";
import { prisma, withTx, Prisma, type Db } from "../../db";
import { AppError, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { customerSchema, specialPriceSchema, walkInSchema } from "@/lib/validation/customers";
import { nextCode } from "../catalog/service";
import { saleDues } from "../sales/dues";
import { ageBucket } from "@/lib/sales-calc";
import { dec, moneyStr, sum } from "@/lib/money";
import { todayISO } from "@/lib/dates";
import { assertCustomerInScope, customerScope, type RepScope } from "../sr/scope";

type Meta = { ip?: string | null; requestId?: string | null };
const ci = "insensitive" as const;

function fieldError(field: string, message: string) {
  return new AppError("VALIDATION_ERROR", message, { fieldErrors: { [field]: [message] } });
}

export const WALKIN_RULE = "The Walk-in Customer is cash-only: its credit limit stays ৳0 and it cannot be made a credit customer or deactivated (decision Q6).";

/** Receivable per customer from the AR ledger (positive = customer owes us, negative = advance / credit). */
export async function customerBalances(db: Db, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const rows = await db.$queryRaw<{ customerId: string; bal: string }[]>`
    SELECT l."customerId", COALESCE(SUM(l."debit" - l."credit"), 0)::text AS bal
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
    WHERE c."systemKey" = 'AR' AND l."customerId" = ANY(${ids}::text[]) GROUP BY l."customerId"`;
  return new Map(rows.map((r) => [r.customerId, r.bal]));
}

const SORTS = { name: "name", code: "code", createdAt: "createdAt", area: "area" } as const;

export type CustomerListQuery = ListQuery & { status?: string; type?: string; area?: string; areaId?: string; repId?: string };

function listWhere(q: CustomerListQuery, scope: RepScope = null): Prisma.CustomerWhereInput {
  // The scope is ANDed, never spread: a filter on the same relation (repId) must narrow it, not replace it.
  return {
    AND: [customerScope(scope)],
    ...(q.areaId ? { areaId: q.areaId } : {}),
    ...(q.repId === "none" ? { NOT: { assignments: { some: { endedAt: null } } }, isWalkIn: false }
      : q.repId ? { assignments: { some: { repId: q.repId, endedAt: null } } } : {}),
    ...(q.search ? { OR: [
      { name: { contains: q.search, mode: ci } }, { code: { contains: q.search, mode: ci } },
      { businessName: { contains: q.search, mode: ci } }, { mobile: { contains: q.search } },
      { area: { contains: q.search, mode: ci } },
    ] } : {}),
    ...(q.status === "ACTIVE" || q.status === "INACTIVE" ? { status: q.status } : {}),
    ...(q.type === "WHOLESALE" || q.type === "RETAIL" || q.type === "BOTH" ? { type: q.type } : {}),
    ...(q.area ? { area: { equals: q.area, mode: ci } } : {}),
  };
}

/** Active assignment (rep id, code, name) per customer. */
const ACTIVE_REP = { where: { endedAt: null }, select: { repId: true, rep: { select: { code: true, type: true, employee: { select: { name: true } } } } } } as const;
type WithAssign = { assignments: { repId: string; rep: { code: string; type: string; employee: { name: string } } }[]; areaRef: { name: string } | null };
const repView = (r: WithAssign) => {
  const a = r.assignments[0];
  return { rep: a ? { id: a.repId, code: a.rep.code, type: a.rep.type, name: a.rep.employee.name } : null, areaName: r.areaRef?.name ?? null };
};

export async function listCustomers(q: CustomerListQuery, scope: RepScope = null) {
  const where = listWhere(q, scope);
  const sort = SORTS[(q.sort ?? "name") as keyof typeof SORTS] ?? "name";
  const [rows, total] = await Promise.all([
    prisma.customer.findMany({
      where, include: { assignments: ACTIVE_REP, areaRef: { select: { name: true } } },
      orderBy: [{ isWalkIn: "desc" }, { [sort]: q.sort ? q.dir : "asc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
    }),
    prisma.customer.count({ where }),
  ]);
  const bal = await customerBalances(prisma, rows.map((r) => r.id));
  return { rows: rows.map(({ assignments, areaRef, ...r }) => ({ ...r, ...repView({ assignments, areaRef }), balance: bal.get(r.id) ?? "0" })), total };
}

/** Every customer matching the filters (for CSV export), with balances. */
export async function allCustomers(q: CustomerListQuery) {
  const rows = await prisma.customer.findMany({ where: listWhere(q), orderBy: [{ isWalkIn: "desc" }, { name: "asc" }] });
  const bal = await customerBalances(prisma, rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, balance: bal.get(r.id) ?? "0" }));
}

export async function areaOptions() {
  const rows = await prisma.customer.findMany({ where: { area: { not: null } }, distinct: ["area"], select: { area: true }, orderBy: { area: "asc" } });
  return rows.map((r) => r.area as string);
}

export async function getCustomer(id: string, scope: RepScope = null) {
  await assertCustomerInScope(prisma, scope, id);
  const row = await prisma.customer.findUnique({ where: { id }, include: { assignments: ACTIVE_REP, areaRef: { select: { name: true } } } });
  if (!row) throw notFound("Customer");
  const { assignments, areaRef, ...c } = row;
  const bal = await customerBalances(prisma, [id]);
  return { ...c, ...repView({ assignments, areaRef }), balance: bal.get(id) ?? "0" };
}

/** Customer ledger / statement: every AR line with a running balance (debit increases what they owe). */
export async function customerLedger(id: string, from?: string, to?: string, scope: RepScope = null) {
  const customer = await getCustomer(id, scope);
  const opening = from
    ? await prisma.$queryRaw<{ bal: string }[]>`
        SELECT COALESCE(SUM(l."debit" - l."credit"), 0)::text AS bal FROM "journal_entry_lines" l
        JOIN "chart_of_accounts" c ON c."id" = l."accountId"
        WHERE c."systemKey" = 'AR' AND l."customerId" = ${id} AND l."date" < ${from}::date`
    : [{ bal: "0" }];
  const lines = await prisma.journalLine.findMany({
    where: {
      customerId: id, account: { systemKey: "AR" },
      ...(from || to ? { date: { ...(from ? { gte: new Date(`${from}T00:00:00Z`) } : {}), ...(to ? { lte: new Date(`${to}T00:00:00Z`) } : {}) } } : {}),
    },
    include: { journalEntry: { select: { entryNo: true, source: true, sourceId: true, narration: true, status: true } } },
    orderBy: [{ date: "asc" }, { journalEntry: { createdAt: "asc" } }, { lineNo: "asc" }],
  });
  let running = new Prisma.Decimal(opening[0].bal);
  const rows = lines.map((l) => {
    running = running.plus(l.debit).minus(l.credit);
    return { id: l.id, date: l.date, entryNo: l.journalEntry.entryNo, source: l.journalEntry.source, sourceId: l.journalEntry.sourceId, narration: l.journalEntry.narration, debit: l.debit.toString(), credit: l.credit.toString(), balance: running.toString() };
  });
  return { customer, from: from ?? null, to: to ?? null, opening: opening[0].bal, rows, closing: running.toString() };
}

/** With a managed area the area text is the area's name (so Phase 3 filters keep working); otherwise the given text. */
async function areaText(db: Db, areaId: string | null, text: string | null | undefined) {
  if (!areaId) return text ?? null;
  const a = await db.area.findUnique({ where: { id: areaId } });
  if (!a) throw fieldError("areaId", "Area not found");
  return a.name;
}

async function assertUnique(db: Db, v: { code: string | null; name: string; mobile: string }, selfId?: string) {
  const not = selfId ? { NOT: { id: selfId } } : {};
  if (v.code && (await db.customer.findFirst({ where: { code: v.code, ...not } }))) throw fieldError("code", "Another customer already uses this code");
  const dup = await db.customer.findFirst({ where: { name: { equals: v.name, mode: ci }, mobile: v.mobile, ...not } });
  if (dup) throw fieldError("name", `Customer "${dup.name}" with this mobile already exists (${dup.code})`);
}

export async function createCustomer(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(customerSchema, raw);
  return withTx(async (tx) => {
    await assertUnique(tx, v);
    const code = v.code ?? (await nextCode(tx, "customer_code_seq", "C", async (c) => !!(await tx.customer.findUnique({ where: { code: c } }))));
    const area = await areaText(tx, v.areaId, v.area);
    const c = await tx.customer.create({ data: { ...v, area, code } });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "Customer", entityId: c.id, after: c, ...meta });
    return c;
  });
}

export async function updateCustomer(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  return withTx(async (tx) => {
    const before = await tx.customer.findUnique({ where: { id } });
    if (!before) throw notFound("Customer");
    let after;
    if (before.isWalkIn) {
      // Decision Q6: refuse any attempt to give the Walk-in Customer credit or another type.
      const r = (raw ?? {}) as Record<string, unknown>;
      if ((r.creditLimit !== undefined && !dec(String(r.creditLimit || "0")).isZero()) || (r.type !== undefined && r.type !== before.type)
          || (r.status !== undefined && r.status !== "ACTIVE")) throw rule(WALKIN_RULE);
      const v = parseInput(walkInSchema, raw);
      after = await tx.customer.update({ where: { id }, data: v });
    } else {
      const v = parseInput(customerSchema, raw);
      await assertUnique(tx, v, id);
      // A form that no longer sends the Phase 3 free-text area keeps it, unless a managed area is chosen.
      const legacy = raw && typeof raw === "object" && "area" in raw ? v.area : before.area;
      const area = v.areaId ? await areaText(tx, v.areaId, legacy) : v.areaId === null && before.areaId ? null : legacy;
      after = await tx.customer.update({ where: { id }, data: { ...v, area, code: v.code ?? before.code } });
    }
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "Customer", entityId: id, before, after, ...meta });
    return after;
  });
}

/** Deactivate (customers:DELETE) or reactivate (customers:EDIT). Customers are never deleted once used. */
export async function setCustomerStatus(actor: AuthContext, id: string, status: "ACTIVE" | "INACTIVE", meta: Meta) {
  return withTx(async (tx) => {
    const before = await tx.customer.findUnique({ where: { id } });
    if (!before) throw notFound("Customer");
    if (before.isWalkIn && status !== "ACTIVE") throw rule(WALKIN_RULE);
    if (before.status === status) return before;
    const after = await tx.customer.update({ where: { id }, data: { status } });
    await audit(tx, { userId: actor.user.id, action: status === "ACTIVE" ? "ACTIVATE" : "DEACTIVATE", entity: "Customer", entityId: id, before: { status: before.status }, after: { status }, ...meta });
    return after;
  });
}

export type CustomerOption = { id: string; code: string; name: string; businessName: string | null; type: string; defaultTier: string; isWalkIn: boolean; creditLimit: string; mobile: string };

export async function customerOptions(search?: string, opts: { includeWalkIn?: boolean; ids?: string[]; scope?: RepScope } = {}): Promise<CustomerOption[]> {
  const rows = await prisma.customer.findMany({
    where: {
      AND: [customerScope(opts.scope ?? null)],
      status: "ACTIVE",
      ...(opts.includeWalkIn === false ? { isWalkIn: false } : {}),
      ...(search ? { OR: [{ name: { contains: search, mode: ci } }, { code: { contains: search, mode: ci } }, { businessName: { contains: search, mode: ci } }, { mobile: { contains: search } }] } : {}),
      ...(opts.ids ? { id: { in: opts.ids } } : {}),
    },
    select: { id: true, code: true, name: true, businessName: true, type: true, defaultTier: true, isWalkIn: true, creditLimit: true, mobile: true },
    orderBy: [{ isWalkIn: "desc" }, { name: "asc" }],
    take: 50,
  });
  return rows.map((r) => ({ ...r, creditLimit: r.creditLimit.toString() }));
}

// ----------------------------- special prices ---------------------------------------------

export async function listSpecialPrices(customerId: string, scope: RepScope = null) {
  await assertCustomerInScope(prisma, scope, customerId);
  const rows = await prisma.customerProductPrice.findMany({
    where: { customerId },
    include: { product: { select: { code: true, name: true, wholesalePrice: true, retailPrice: true, unit: { select: { shortName: true } } } } },
    orderBy: { product: { name: "asc" } },
  });
  return rows.map((r) => ({
    productId: r.productId, code: r.product.code, name: r.product.name, unit: r.product.unit.shortName,
    price: r.price.toString(), wholesalePrice: r.product.wholesalePrice.toString(), retailPrice: r.product.retailPrice.toString(),
    validFrom: r.validFrom, validTo: r.validTo,
  }));
}

export async function setSpecialPrice(actor: AuthContext, customerId: string, raw: unknown, meta: Meta) {
  const v = parseInput(specialPriceSchema, raw);
  return withTx(async (tx) => {
    const c = await tx.customer.findUnique({ where: { id: customerId } });
    if (!c) throw notFound("Customer");
    const p = await tx.product.findUnique({ where: { id: v.productId } });
    if (!p) throw fieldError("productId", "Product not found");
    const before = await tx.customerProductPrice.findUnique({ where: { customerId_productId: { customerId, productId: v.productId } } });
    const data = { price: v.price, validFrom: v.validFrom ? new Date(`${v.validFrom}T00:00:00Z`) : null, validTo: v.validTo ? new Date(`${v.validTo}T00:00:00Z`) : null };
    const after = await tx.customerProductPrice.upsert({
      where: { customerId_productId: { customerId, productId: v.productId } },
      create: { customerId, productId: v.productId, ...data },
      update: data,
    });
    await audit(tx, { userId: actor.user.id, action: before ? "UPDATE_SPECIAL_PRICE" : "CREATE_SPECIAL_PRICE", entity: "Customer", entityId: customerId, before: before ?? undefined, after: { ...after, product: p.code }, ...meta });
    return { customerId, productId: v.productId };
  });
}

export async function removeSpecialPrice(actor: AuthContext, customerId: string, productId: string, meta: Meta) {
  return withTx(async (tx) => {
    const before = await tx.customerProductPrice.findUnique({ where: { customerId_productId: { customerId, productId } } });
    if (!before) throw notFound("Special price");
    await tx.customerProductPrice.delete({ where: { customerId_productId: { customerId, productId } } });
    await audit(tx, { userId: actor.user.id, action: "DELETE_SPECIAL_PRICE", entity: "Customer", entityId: customerId, before, ...meta });
    return { customerId, productId };
  });
}

// ----------------------------- due list and ageing ----------------------------------------

export type DueRow = {
  customerId: string; code: string; name: string; area: string | null; mobile: string;
  balance: string; d0_30: string; d31_60: string; d61_90: string; d90p: string; other: string; advance: string; invoices: number;
};

/**
 * Due list with ageing (by invoice date) as of a date. Built from derived invoice dues and the AR ledger:
 * the part of the balance not explained by open invoices (opening balances) shows as "other",
 * and a credit balance (overpayment, decision 4) as an advance.
 */
export async function dueList(f: { asOf?: string; search?: string; area?: string; salesRepId?: string; scope?: RepScope } = {}) {
  const asOf = f.asOf ?? todayISO();
  const balRows = await prisma.$queryRaw<{ customerId: string; bal: string }[]>`
    SELECT l."customerId", SUM(l."debit" - l."credit")::text AS bal
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
    WHERE c."systemKey" = 'AR' AND l."customerId" IS NOT NULL AND l."date" <= ${asOf}::date
    GROUP BY l."customerId" HAVING SUM(l."debit" - l."credit") <> 0`;
  const dues = await saleDues(prisma, { onlyOpen: true, asOf });
  const ids = [...new Set([...balRows.map((r) => r.customerId), ...dues.map((d) => d.customerId)])];
  const customers = await prisma.customer.findMany({
    where: {
      id: { in: ids },
      AND: [customerScope(f.scope ?? null)],
      ...(f.search ? { OR: [{ name: { contains: f.search, mode: ci } }, { code: { contains: f.search, mode: ci } }, { mobile: { contains: f.search } }] } : {}),
      ...(f.area ? { area: { equals: f.area, mode: ci } } : {}),
    },
    orderBy: { name: "asc" },
  });
  let repSales: Set<string> | null = null;
  if (f.salesRepId) {
    const s = await prisma.sale.findMany({ where: { salesRepId: f.salesRepId, status: "POSTED" }, select: { id: true } });
    repSales = new Set(s.map((x) => x.id));
  }
  const bal = new Map(balRows.map((r) => [r.customerId, r.bal]));
  const byCustomer = Map.groupBy(dues.filter((d) => !repSales || repSales.has(d.id)), (d) => d.customerId);
  const rows: DueRow[] = [];
  for (const c of customers) {
    const mine = byCustomer.get(c.id) ?? [];
    if (repSales && !mine.length) continue;
    const b = { d0_30: [] as string[], d31_60: [] as string[], d61_90: [] as string[], d90p: [] as string[] };
    for (const d of mine) b[ageBucket(d.date, asOf)].push(d.due);
    const invoiceDue = sum(mine.map((d) => d.due));
    const balance = dec(bal.get(c.id) ?? "0");
    const diff = balance.minus(invoiceDue);
    rows.push({
      customerId: c.id, code: c.code, name: c.name, area: c.area, mobile: c.mobile,
      balance: moneyStr(balance), d0_30: moneyStr(sum(b.d0_30)), d31_60: moneyStr(sum(b.d31_60)), d61_90: moneyStr(sum(b.d61_90)), d90p: moneyStr(sum(b.d90p)),
      other: moneyStr(diff.gt(0) ? diff : 0), advance: moneyStr(diff.lt(0) ? diff.neg() : 0), invoices: mine.length,
    });
  }
  const totals = (["balance", "d0_30", "d31_60", "d61_90", "d90p", "other", "advance"] as const).reduce(
    (acc, k) => ({ ...acc, [k]: moneyStr(sum(rows.map((r) => r[k]))) }), {} as Record<string, string>);
  return { asOf, rows, totals };
}

/** Open invoices of one customer, oldest first (for collections and the customer page). */
export async function openInvoices(customerId: string) {
  return saleDues(prisma, { customerId, onlyOpen: true });
}
