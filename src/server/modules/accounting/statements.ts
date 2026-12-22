import "server-only";
import { prisma, Prisma } from "../../db";
import { AppError, notFound } from "../../errors";
import { D, dec, moneyStr, type Dec } from "@/lib/money";
import { isValidISODate } from "@/lib/dates";
import type { AccountType, JournalSource } from "@/generated/prisma/enums";

/**
 * Financial statements (Phase 4, M8; owner decisions D16, D17; mandatory rule M1).
 * Every figure is worked out from journal lines at the time of asking. Reversed entries stay in the
 * ledger and their reversal entries cancel them, so all lines are counted. No balance is stored (D14).
 * Profit & Loss leaves out the year-end closing entry, so a closed year still shows its result.
 */

const MAX_DAYS = 366 * 5 + 2;

/** Ranges are checked and capped at five years to protect the database (plan §M8). */
export function assertRange(from: string, to: string) {
  if (!isValidISODate(from) || !isValidISODate(to)) throw new AppError("VALIDATION_ERROR", "Enter valid dates", { fieldErrors: { from: ["Invalid date"] } });
  if (from > to) throw new AppError("VALIDATION_ERROR", "From must be on or before To", { fieldErrors: { to: ["Must be on or after From"] } });
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (days > MAX_DAYS) throw new AppError("VALIDATION_ERROR", "Choose a period of at most five years", { fieldErrors: { from: ["Period too long"] } });
}
export function assertDate(d: string) {
  if (!isValidISODate(d)) throw new AppError("VALIDATION_ERROR", "Enter a valid date", { fieldErrors: { asOf: ["Invalid date"] } });
}

type Acc = { id: string; code: string; name: string; type: AccountType; normalBalance: "DEBIT" | "CREDIT"; isGroup: boolean; parentId: string | null; systemKey: string | null };

async function chart() {
  const rows = await prisma.chartOfAccount.findMany({ select: { id: true, code: true, name: true, type: true, normalBalance: true, isGroup: true, parentId: true, systemKey: true }, orderBy: { code: "asc" } });
  const byId = new Map(rows.map((r) => [r.id, r as Acc]));
  /** Top-level group of an account (e.g. 5000 Cost of Sales, 6000 Operating Expenses). */
  const root = (a: Acc): Acc => { let x = a; while (x.parentId && byId.has(x.parentId)) x = byId.get(x.parentId)!; return x; };
  const isUnder = (a: Acc, code: string) => { let x: Acc | undefined = a; while (x) { if (x.code === code) return true; x = x.parentId ? byId.get(x.parentId) : undefined; } return false; };
  return { rows: rows as Acc[], byId, root, isUnder };
}

/** Net Dr − Cr per account over a date window, optionally leaving out some journal sources. */
async function netByAccount(opts: { from?: string; to?: string; excludeSources?: JournalSource[] }) {
  const conds: Prisma.Sql[] = [Prisma.sql`TRUE`];
  if (opts.from) conds.push(Prisma.sql`l."date" >= ${opts.from}::date`);
  if (opts.to) conds.push(Prisma.sql`l."date" <= ${opts.to}::date`);
  if (opts.excludeSources?.length) conds.push(Prisma.sql`e."source"::text NOT IN (${Prisma.join(opts.excludeSources)})`);
  const rows = await prisma.$queryRaw<{ accountId: string; dr: string; cr: string }[]>`
    SELECT l."accountId", SUM(l."debit")::text AS dr, SUM(l."credit")::text AS cr
    FROM "journal_entry_lines" l JOIN "journal_entries" e ON e."id" = l."journalEntryId"
    WHERE ${Prisma.join(conds, " AND ")}
    GROUP BY l."accountId"`;
  return new Map(rows.map((r) => [r.accountId, { dr: dec(r.dr), cr: dec(r.cr) }]));
}

/** Balance in the account's own direction (debit-normal: Dr − Cr; credit-normal: Cr − Dr). */
const natural = (a: Acc, n: { dr: Dec; cr: Dec } | undefined) => (n ? (a.normalBalance === "DEBIT" ? n.dr.minus(n.cr) : n.cr.minus(n.dr)) : new D(0));

// ───────────────────────────── Trial balance ─────────────────────────────

export async function trialBalance(asOf: string) {
  assertDate(asOf);
  const [{ rows }, net] = await Promise.all([chart(), netByAccount({ to: asOf })]);
  let totalDr = new D(0), totalCr = new D(0);
  const lines = rows.filter((a) => !a.isGroup && net.has(a.id)).map((a) => {
    const n = net.get(a.id)!;
    const bal = n.dr.minus(n.cr);
    totalDr = totalDr.plus(D.max(bal, 0)); totalCr = totalCr.plus(D.max(bal.neg(), 0));
    return { id: a.id, code: a.code, name: a.name, type: a.type, debit: moneyStr(D.max(bal, 0)), credit: moneyStr(D.max(bal.neg(), 0)), periodDebit: moneyStr(n.dr), periodCredit: moneyStr(n.cr) };
  }).filter((l) => l.debit !== "0.00" || l.credit !== "0.00");
  return { asOf, lines, totalDebit: moneyStr(totalDr), totalCredit: moneyStr(totalCr), balanced: totalDr.equals(totalCr) };
}

// ───────────────────────────── General ledger ─────────────────────────────

export async function generalLedger(accountId: string, from: string, to: string) {
  assertRange(from, to);
  const account = await prisma.chartOfAccount.findUnique({ where: { id: accountId }, select: { id: true, code: true, name: true, type: true, normalBalance: true, isGroup: true } });
  if (!account) throw notFound("Account");
  if (account.isGroup) throw new AppError("VALIDATION_ERROR", "Choose an account, not a group", { fieldErrors: { accountId: ["Choose an account"] } });
  const sign = account.normalBalance === "DEBIT" ? 1 : -1;
  const before = await prisma.$queryRaw<{ net: string }[]>`
    SELECT COALESCE(SUM("debit" - "credit"), 0)::text AS net FROM "journal_entry_lines" WHERE "accountId" = ${accountId} AND "date" < ${from}::date`;
  const opening = dec(before[0].net).times(sign);
  const lines = await prisma.journalLine.findMany({
    where: { accountId, date: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } },
    include: {
      journalEntry: { select: { id: true, entryNo: true, source: true, sourceId: true, narration: true, reversalOfId: true } },
      customer: { select: { name: true } }, supplier: { select: { companyName: true } },
    },
    orderBy: [{ date: "asc" }, { journalEntry: { createdAt: "asc" } }, { lineNo: "asc" }],
  });
  let running = opening, dr = new D(0), cr = new D(0);
  const rows = lines.map((l) => {
    const d = dec(l.debit.toString()), c = dec(l.credit.toString());
    dr = dr.plus(d); cr = cr.plus(c);
    running = running.plus(d.minus(c).times(sign));
    return {
      id: l.id, date: l.date, entryNo: l.journalEntry.entryNo, source: l.journalEntry.source, sourceId: l.journalEntry.sourceId,
      narration: l.journalEntry.narration, memo: l.memo, party: l.customer?.name ?? l.supplier?.companyName ?? null,
      debit: moneyStr(d), credit: moneyStr(c), balance: moneyStr(running),
    };
  });
  return { account, from, to, opening: moneyStr(opening), rows, totalDebit: moneyStr(dr), totalCredit: moneyStr(cr), closing: moneyStr(running) };
}

// ───────────────────────────── Profit & loss ─────────────────────────────

type Section = { key: string; title: string; lines: { id: string; code: string; name: string; amount: string }[]; total: string };

const SALES_KEYS = new Set(["SALES_WHOLESALE", "SALES_RETAIL", "SALES_RETURNS", "SALES_DISCOUNT"]);

export async function profitLoss(from: string, to: string) {
  assertRange(from, to);
  const [c, net] = await Promise.all([chart(), netByAccount({ from, to, excludeSources: ["YEAR_END_CLOSE"] })]);
  const sec = (key: string, title: string, pick: (a: Acc) => boolean, signOf: (a: Acc) => 1 | -1): Section & { dec: Dec } => {
    let total = new D(0);
    const lines = c.rows.filter((a) => !a.isGroup && pick(a) && net.has(a.id)).map((a) => {
      const n = net.get(a.id)!;
      // Income shown as Cr − Dr, expenses as Dr − Cr, whatever the account's own direction (contra accounts go negative).
      const amt = signOf(a) === 1 ? n.cr.minus(n.dr) : n.dr.minus(n.cr);
      total = total.plus(amt);
      return { id: a.id, code: a.code, name: a.name, amount: moneyStr(amt) };
    }).filter((l) => l.amount !== "0.00");
    return { key, title, lines, total: moneyStr(total), dec: total };
  };
  const sales = sec("sales", "Sales", (a) => a.type === "INCOME" && SALES_KEYS.has(a.systemKey ?? ""), () => 1);
  const cos = sec("costOfSales", "Cost of sales", (a) => a.type === "EXPENSE" && c.root(a).code === "5000", () => -1);
  const otherIncome = sec("otherIncome", "Other income", (a) => a.type === "INCOME" && !SALES_KEYS.has(a.systemKey ?? ""), () => 1);
  const expenses = sec("expenses", "Operating expenses", (a) => a.type === "EXPENSE" && c.root(a).code !== "5000", () => -1);
  const gross = sales.dec.minus(cos.dec);
  const netProfit = gross.plus(otherIncome.dec).minus(expenses.dec);
  const strip = (s: Section & { dec: Dec }): Section => ({ key: s.key, title: s.title, lines: s.lines, total: s.total });
  return {
    from, to,
    sections: [strip(sales), strip(cos), strip(otherIncome), strip(expenses)],
    grossProfit: moneyStr(gross), netProfit: moneyStr(netProfit),
  };
}

// ───────────────────────────── Balance sheet ─────────────────────────────

export async function balanceSheet(asOf: string) {
  assertDate(asOf);
  const [c, net] = await Promise.all([chart(), netByAccount({ to: asOf })]);
  const groupOf = (a: Acc) => (a.parentId ? c.byId.get(a.parentId) : undefined);
  const side = (type: AccountType) => {
    const groups = new Map<string, { code: string; name: string; lines: { id: string; code: string; name: string; amount: string }[]; total: Dec }>();
    let total = new D(0);
    for (const a of c.rows.filter((x) => !x.isGroup && x.type === type)) {
      const amt = type === "ASSET" ? natural({ ...a, normalBalance: "DEBIT" }, net.get(a.id)) : natural({ ...a, normalBalance: "CREDIT" }, net.get(a.id));
      if (amt.isZero()) continue;
      const g = groupOf(a) ?? a;
      const key = g.id;
      if (!groups.has(key)) groups.set(key, { code: g.code, name: g.name, lines: [], total: new D(0) });
      const grp = groups.get(key)!;
      grp.lines.push({ id: a.id, code: a.code, name: a.name, amount: moneyStr(amt) });
      grp.total = grp.total.plus(amt);
      total = total.plus(amt);
    }
    return { groups: [...groups.values()].sort((x, y) => x.code.localeCompare(y.code)).map((g) => ({ ...g, total: moneyStr(g.total) })), total };
  };
  const assets = side("ASSET"), liabilities = side("LIABILITY"), equity = side("EQUITY");
  // Income and expenses not yet closed into Retained Earnings (the current and any unclosed year).
  let unclosed = new D(0);
  for (const a of c.rows.filter((x) => !x.isGroup && (x.type === "INCOME" || x.type === "EXPENSE"))) {
    const n = net.get(a.id);
    if (n) unclosed = unclosed.plus(n.cr.minus(n.dr));
  }
  const equityTotal = equity.total.plus(unclosed);
  const liabEq = liabilities.total.plus(equityTotal);
  return {
    asOf,
    assets: { groups: assets.groups, total: moneyStr(assets.total) },
    liabilities: { groups: liabilities.groups, total: moneyStr(liabilities.total) },
    equity: { groups: equity.groups, profitNotClosed: moneyStr(unclosed), total: moneyStr(equityTotal) },
    totalLiabilitiesAndEquity: moneyStr(liabEq),
    balanced: assets.total.equals(liabEq),
  };
}

// ───────────────────────────── Cash flow (direct, D16) ─────────────────────────────

/** Trading documents: all of their cash is operating. */
// Phase 5 Step 6e (OD-11, 22-12-2026): salary payments and their reversals are operating, "Salaries paid".
const OPERATING_SOURCES = new Set<string>(["SALE", "SALES_RETURN", "CUSTOMER_COLLECTION", "PURCHASE", "PURCHASE_RETURN", "SUPPLIER_PAYMENT", "STOCK_ADJUSTMENT", "EXPENSE", "INCOME", "COMMISSION", "SR_SETTLEMENT", "SALARY_PAYMENT"]);
const SOURCE_LABEL: Record<string, string> = {
  SALE: "Cash sales", CUSTOMER_COLLECTION: "Collections from customers", SALES_RETURN: "Refunds to customers",
  PURCHASE: "Cash purchases and landed costs", SUPPLIER_PAYMENT: "Payments to suppliers", PURCHASE_RETURN: "Refunds from suppliers",
  STOCK_ADJUSTMENT: "Stock adjustments", EXPENSE: "Expenses paid", INCOME: "Other income received", COMMISSION: "Commission", SR_SETTLEMENT: "SR / DSR settlements",
  SALARY_PAYMENT: "Salaries paid",
};

type Bucket = "operating" | "investing" | "financing" | "unclassified";

/**
 * Cash flow for a period, direct method. Money accounts are the cash, bank and mobile accounts.
 * A trading document's cash is operating, named by document. For vouchers, opening entries and other
 * journals, each counter-account line is classified (D16): income, expense, AR, AP → operating; Fixed
 * Assets (1600) → investing; Capital (3100), Drawings (3200), Loans (2500) → financing; anything else
 * → Unclassified, shown as such. Transfers between money accounts are left out. A reversal is
 * classified like the entry it reverses.
 */
export async function cashFlow(from: string, to: string) {
  assertRange(from, to);
  const c = await chart();
  const moneyIds = new Set((await prisma.moneyAccount.findMany({ select: { coaId: true } })).map((m) => m.coaId));
  const ids = [...moneyIds];
  const balAt = async (cond: Prisma.Sql) => dec((await prisma.$queryRaw<{ n: string }[]>`
    SELECT COALESCE(SUM("debit" - "credit"), 0)::text AS n FROM "journal_entry_lines" WHERE "accountId" = ANY(${ids}::text[]) AND ${cond}`)[0].n);
  const opening = await balAt(Prisma.sql`"date" < ${from}::date`);
  const closing = await balAt(Prisma.sql`"date" <= ${to}::date`);

  const lines = await prisma.$queryRaw<{ entryId: string; source: string; origSource: string | null; accountId: string; dr: string; cr: string }[]>`
    SELECT e."id" AS "entryId", e."source"::text AS source, o."source"::text AS "origSource", l."accountId", l."debit"::text AS dr, l."credit"::text AS cr
    FROM "journal_entries" e
    JOIN "journal_entry_lines" l ON l."journalEntryId" = e."id"
    LEFT JOIN "journal_entries" o ON o."id" = e."reversalOfId"
    WHERE e."date" BETWEEN ${from}::date AND ${to}::date
      AND EXISTS (SELECT 1 FROM "journal_entry_lines" m WHERE m."journalEntryId" = e."id" AND m."accountId" = ANY(${ids}::text[]))`;

  const byEntry = new Map<string, typeof lines>();
  for (const l of lines) { if (!byEntry.has(l.entryId)) byEntry.set(l.entryId, []); byEntry.get(l.entryId)!.push(l); }

  const buckets: Record<Bucket, Map<string, Dec>> = { operating: new Map(), investing: new Map(), financing: new Map(), unclassified: new Map() };
  const add = (b: Bucket, label: string, amt: Dec) => { if (!amt.isZero()) buckets[b].set(label, (buckets[b].get(label) ?? new D(0)).plus(amt)); };
  const classify = (a: Acc): Bucket => {
    if (a.type === "INCOME" || a.type === "EXPENSE" || a.systemKey === "AR" || a.systemKey === "AP") return "operating";
    if (c.isUnder(a, "1600")) return "investing";
    if (c.isUnder(a, "3100") || c.isUnder(a, "3200") || c.isUnder(a, "2500")) return "financing";
    return "unclassified";
  };

  for (const entry of byEntry.values()) {
    const src = entry[0].source === "REVERSAL" ? (entry[0].origSource ?? "REVERSAL") : entry[0].source;
    const cash = entry.filter((l) => moneyIds.has(l.accountId)).reduce((s, l) => s.plus(dec(l.dr)).minus(dec(l.cr)), new D(0));
    if (cash.isZero()) continue; // contra between money accounts, or no net cash
    if (OPERATING_SOURCES.has(src)) { add("operating", SOURCE_LABEL[src] ?? src, cash); continue; }
    for (const l of entry.filter((x) => !moneyIds.has(x.accountId))) {
      const a = c.byId.get(l.accountId)!;
      add(classify(a), `${a.code} ${a.name}`, dec(l.cr).minus(dec(l.dr)));
    }
  }
  const out = (b: Bucket) => {
    const items = [...buckets[b].entries()].map(([label, amt]) => ({ label, amount: moneyStr(amt) })).sort((x, y) => x.label.localeCompare(y.label));
    return { items, total: moneyStr([...buckets[b].values()].reduce((s, v) => s.plus(v), new D(0))) };
  };
  const sections = { operating: out("operating"), investing: out("investing"), financing: out("financing"), unclassified: out("unclassified") };
  const netChange = (["operating", "investing", "financing", "unclassified"] as Bucket[]).reduce((s, b) => s.plus(dec(sections[b].total)), new D(0));
  return { from, to, opening: moneyStr(opening), ...sections, netChange: moneyStr(netChange), closing: moneyStr(closing), reconciles: opening.plus(netChange).equals(closing) };
}

// ───────────────────────────── Cashbook & cash position ─────────────────────────────

/** Daily cashbook of one money account: every receipt and payment with a running balance. */
export async function cashbook(moneyAccountId: string, from: string, to: string) {
  const acc = await prisma.moneyAccount.findUnique({ where: { id: moneyAccountId } });
  if (!acc) throw notFound("Money account");
  const gl = await generalLedger(acc.coaId, from, to);
  return { moneyAccount: { id: acc.id, name: acc.name, kind: acc.kind }, ...gl };
}

export async function cashPosition(asOf: string) {
  assertDate(asOf);
  const accounts = await prisma.moneyAccount.findMany({ include: { coa: { select: { code: true } } }, orderBy: [{ kind: "asc" }, { name: "asc" }] });
  const net = await netByAccount({ to: asOf });
  let total = new D(0);
  const rows = accounts.map((a) => {
    const n = net.get(a.coaId);
    const bal = n ? n.dr.minus(n.cr) : new D(0);
    total = total.plus(bal);
    return { id: a.id, name: a.name, kind: a.kind, code: a.coa.code, isActive: a.isActive, balance: moneyStr(bal) };
  });
  return { asOf, rows, total: moneyStr(total) };
}

// ───────────────────────────── Supplier statement ─────────────────────────────

export async function supplierStatement(supplierId: string, from: string, to: string) {
  assertRange(from, to);
  const supplier = await prisma.supplier.findUnique({ where: { id: supplierId }, select: { id: true, code: true, companyName: true, mobile: true } });
  if (!supplier) throw notFound("Supplier");
  const before = await prisma.$queryRaw<{ bal: string }[]>`
    SELECT COALESCE(SUM(l."credit" - l."debit"), 0)::text AS bal FROM "journal_entry_lines" l
    JOIN "chart_of_accounts" c ON c."id" = l."accountId"
    WHERE c."systemKey" = 'AP' AND l."supplierId" = ${supplierId} AND l."date" < ${from}::date`;
  const lines = await prisma.journalLine.findMany({
    where: { supplierId, account: { systemKey: "AP" }, date: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } },
    include: { journalEntry: { select: { entryNo: true, source: true, sourceId: true, narration: true } } },
    orderBy: [{ date: "asc" }, { journalEntry: { createdAt: "asc" } }, { lineNo: "asc" }],
  });
  let running = dec(before[0].bal);
  const opening = running;
  const rows = lines.map((l) => {
    running = running.plus(dec(l.credit.toString())).minus(dec(l.debit.toString()));
    return { id: l.id, date: l.date, entryNo: l.journalEntry.entryNo, source: l.journalEntry.source, sourceId: l.journalEntry.sourceId, narration: l.journalEntry.narration, debit: moneyStr(l.debit.toString()), credit: moneyStr(l.credit.toString()), balance: moneyStr(running) };
  });
  return { supplier, from, to, opening: moneyStr(opening), rows, closing: moneyStr(running) };
}
