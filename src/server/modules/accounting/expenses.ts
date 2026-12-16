import "server-only";
import { randomUUID } from "node:crypto";
import { prisma, withTx, Prisma, type Tx } from "../../db";
import { AppError, forbidden, notFound } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import { can, type AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { postJournal } from "../../posting/journal";
import { nextDocNumber } from "../../posting/numbering";
import { assertFundsAvailable } from "../../posting/funds";
import { assertNotFuture } from "../purchases/service";
import { reversalInfo } from "./reversals";
import { categorySchema, expenseIncomeSchema } from "@/lib/validation/accounting";
import { dec, money, moneyStr } from "@/lib/money";
import { isoToDbDate } from "@/lib/dates";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * Expenses and other income (Phase 4, M4; owner decisions D5, D11).
 *   Expense: Dr the category's expense account / Cr the cash, bank or mobile account (overdraw policy).
 *   Income:  Dr the cash, bank or mobile account / Cr the category's income account.
 * Posted when saved, by a user with accounting CREATE and POST; numbered EX- / IN- per financial year.
 * No drafts and no edits: a mistake is reversed (reversals.ts) and entered again.
 */

export type ExpenseIncomeKind = "EXPENSE" | "INCOME";

const fieldError = (field: string, message: string) => new AppError("VALIDATION_ERROR", message, { fieldErrors: { [field]: [message] } });

function assertCanPost(actor: AuthContext) {
  if (!can(actor, "accounting", "CREATE") || !can(actor, "accounting", "POST")) {
    throw forbidden("Recording expenses and income needs the accounting create and post permissions");
  }
}

// ───────────────────────────── Categories ─────────────────────────────

export async function listCategories(kind: ExpenseIncomeKind) {
  const include = { coa: { select: { code: true, name: true, isActive: true } } } as const;
  const rows = kind === "EXPENSE"
    ? await prisma.expenseCategory.findMany({ include: { ...include, _count: { select: { expenses: true } } }, orderBy: { name: "asc" } })
    : await prisma.incomeCategory.findMany({ include: { ...include, _count: { select: { incomes: true } } }, orderBy: { name: "asc" } });
  return rows.map((r) => ({
    id: r.id, name: r.name, isActive: r.isActive, coaId: r.coaId, coaCode: r.coa.code, coaName: r.coa.name,
    used: "expenses" in r._count ? r._count.expenses : (r._count as { incomes: number }).incomes,
  }));
}

export async function categoryOptions(kind: ExpenseIncomeKind) {
  const where = { isActive: true };
  const select = { id: true, name: true, coa: { select: { code: true } } } as const;
  const rows = kind === "EXPENSE"
    ? await prisma.expenseCategory.findMany({ where, select, orderBy: { name: "asc" } })
    : await prisma.incomeCategory.findMany({ where, select, orderBy: { name: "asc" } });
  return rows.map((r) => ({ id: r.id, name: r.name, coaCode: r.coa.code }));
}

/** The account must be an active leaf of the right type that documents may use (the database checks the same). */
async function assertCategoryAccount(tx: Tx, kind: ExpenseIncomeKind, coaId: string) {
  const acc = await tx.chartOfAccount.findUnique({ where: { id: coaId } });
  const bad = !acc || acc.type !== kind || acc.isGroup || !acc.isActive
    || ["COGS", "ROUNDING", "SALES_WHOLESALE", "SALES_RETAIL", "SALES_RETURNS", "SALES_DISCOUNT"].includes(acc.systemKey ?? "");
  if (bad) throw fieldError("coaId", `Select an active ${kind === "EXPENSE" ? "expense" : "income"} account (not a group or a sales / cost of goods account)`);
}

export async function saveCategory(actor: AuthContext, kind: ExpenseIncomeKind, id: string | null, raw: unknown, meta: Meta) {
  const v = parseInput(categorySchema, raw);
  const entity = kind === "EXPENSE" ? "ExpenseCategory" : "IncomeCategory";
  return withTx(async (tx) => {
    await assertCategoryAccount(tx, kind, v.coaId);
    const delegate = (kind === "EXPENSE" ? tx.expenseCategory : tx.incomeCategory) as unknown as typeof tx.expenseCategory;
    const dup = await delegate.findFirst({ where: { name: { equals: v.name, mode: "insensitive" }, ...(id ? { NOT: { id } } : {}) } });
    if (dup) throw fieldError("name", "A category with this name already exists");
    if (!id) {
      const created = await delegate.create({ data: { name: v.name, coaId: v.coaId, isActive: v.isActive } });
      await audit(tx, { userId: actor.user.id, action: "CREATE", entity, entityId: created.id, after: v, ...meta });
      return created;
    }
    const before = await delegate.findUnique({ where: { id } });
    if (!before) throw notFound("Category");
    // Changing the account affects new entries only: posted ones keep the account in their journal lines.
    const after = await delegate.update({ where: { id }, data: { name: v.name, coaId: v.coaId, isActive: v.isActive } });
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity, entityId: id, before: { name: before.name, coaId: before.coaId, isActive: before.isActive }, after: v, ...meta });
    return after;
  });
}

// ───────────────────────────── Documents ─────────────────────────────

export async function recordExpenseIncome(actor: AuthContext, kind: ExpenseIncomeKind, raw: unknown, meta: Meta) {
  assertCanPost(actor);
  const v = parseInput(expenseIncomeSchema, raw);
  assertNotFuture(v.date);
  const amount = money(dec(v.amount));
  return withTx(async (tx) => {
    const category = kind === "EXPENSE"
      ? await tx.expenseCategory.findUnique({ where: { id: v.categoryId } })
      : await tx.incomeCategory.findUnique({ where: { id: v.categoryId } });
    if (!category || !category.isActive) throw fieldError("categoryId", "Select an active category");
    const acc = await tx.moneyAccount.findUnique({ where: { id: v.moneyAccountId } });
    if (!acc || !acc.isActive) throw fieldError("moneyAccountId", "Select an active cash, bank or mobile account");

    const id = randomUUID();
    if (kind === "EXPENSE") {
      await assertFundsAvailable(tx, actor, {
        date: v.date, outflows: [{ moneyAccountId: acc.id, amount }], document: "Expense", entity: "Expense", entityId: id,
        override: { reason: v.overdraw?.reason ?? null }, meta,
      });
    }
    const no = await nextDocNumber(tx, kind, v.date);
    const memo = v.description ?? null;
    const je = await postJournal(tx, {
      date: v.date, source: kind, sourceId: id, userId: actor.user.id,
      narration: `${kind === "EXPENSE" ? "Expense" : "Income"} ${no}: ${category.name}${v.reference ? ` (ref ${v.reference})` : ""}${memo ? ` - ${memo}` : ""}`,
      lines: kind === "EXPENSE"
        ? [{ account: { id: category.coaId }, debit: amount, memo }, { account: { id: acc.coaId }, credit: amount }]
        : [{ account: { id: acc.coaId }, debit: amount }, { account: { id: category.coaId }, credit: amount, memo }],
    });
    const common = { id, date: isoToDbDate(v.date), categoryId: category.id, moneyAccountId: acc.id, amount: moneyStr(amount), reference: v.reference ?? null, description: memo, journalEntryId: je.id, createdById: actor.user.id };
    if (kind === "EXPENSE") await tx.expense.create({ data: { ...common, expenseNo: no } });
    else await tx.income.create({ data: { ...common, incomeNo: no } });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: kind === "EXPENSE" ? "Expense" : "Income", entityId: id, after: { no, date: v.date, category: category.name, moneyAccount: acc.name, amount: moneyStr(amount), reference: v.reference ?? null }, ...meta });
    return { id, no, entryNo: je.entryNo };
  });
}

export type ExpenseIncomeListQuery = ListQuery & { from?: string; to?: string; categoryId?: string; moneyAccountId?: string; status?: string };

export async function listExpenseIncome(kind: ExpenseIncomeKind, q: ExpenseIncomeListQuery) {
  const no = kind === "EXPENSE" ? "expenseNo" : "incomeNo";
  const where = {
    ...(q.categoryId ? { categoryId: q.categoryId } : {}),
    ...(q.moneyAccountId ? { moneyAccountId: q.moneyAccountId } : {}),
    ...(q.status === "POSTED" || q.status === "REVERSED" ? { status: q.status } : {}),
    ...(q.from || q.to ? { date: { ...(q.from ? { gte: isoToDbDate(q.from) } : {}), ...(q.to ? { lte: isoToDbDate(q.to) } : {}) } } : {}),
    ...(q.search ? { OR: [{ [no]: { contains: q.search, mode: "insensitive" } }, { reference: { contains: q.search, mode: "insensitive" } }, { description: { contains: q.search, mode: "insensitive" } }] } : {}),
  } as Prisma.ExpenseWhereInput;
  const args = {
    where, include: { category: { select: { name: true } }, moneyAccount: { select: { name: true } } },
    orderBy: [{ date: "desc" as const }, { createdAt: "desc" as const }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
  };
  const [rows, total, sum] = kind === "EXPENSE"
    ? await Promise.all([prisma.expense.findMany(args), prisma.expense.count({ where }), prisma.expense.aggregate({ where: { ...where, status: "POSTED" }, _sum: { amount: true } })])
    : await Promise.all([prisma.income.findMany(args as never), prisma.income.count({ where: where as Prisma.IncomeWhereInput }), prisma.income.aggregate({ where: { ...(where as Prisma.IncomeWhereInput), status: "POSTED" }, _sum: { amount: true } })]);
  return {
    rows: (rows as Array<{ id: string; date: Date; amount: unknown; reference: string | null; description: string | null; status: string; category: { name: string }; moneyAccount: { name: string } } & Record<string, unknown>>).map((r) => ({
      id: r.id, no: String(r[no]), date: r.date, amount: moneyStr(String(r.amount)), reference: r.reference, description: r.description, status: r.status, category: r.category.name, moneyAccount: r.moneyAccount.name,
    })),
    total,
    postedTotal: moneyStr(sum._sum.amount?.toString() ?? "0"),
  };
}

export async function getExpenseIncome(kind: ExpenseIncomeKind, id: string) {
  const include = {
    category: { include: { coa: { select: { code: true, name: true } } } },
    moneyAccount: { select: { name: true, kind: true } },
    journalEntry: { select: { id: true, entryNo: true } },
  } as const;
  const d = kind === "EXPENSE"
    ? await prisma.expense.findUnique({ where: { id }, include })
    : await prisma.income.findUnique({ where: { id }, include });
  if (!d) throw notFound(kind === "EXPENSE" ? "Expense" : "Income");
  const users = await prisma.user.findMany({ where: { id: { in: [d.createdById, d.reversedById].filter((x): x is string => !!x) } }, select: { id: true, fullName: true } });
  const name = (uid: string | null) => users.find((u) => u.id === uid)?.fullName ?? null;
  const reversal = d.reversalEntryId ? await prisma.journalEntry.findUnique({ where: { id: d.reversalEntryId }, select: { entryNo: true, date: true } }) : null;
  return {
    ...d,
    no: "expenseNo" in d ? d.expenseNo : (d as { incomeNo: string }).incomeNo,
    amount: moneyStr(d.amount.toString()),
    createdBy: name(d.createdById), reversedBy: name(d.reversedById), reversal,
    reversalRule: d.status === "POSTED" ? await reversalInfo(kind === "EXPENSE" ? "Expense" : "Income", id, d.amount) : null,
  };
}
