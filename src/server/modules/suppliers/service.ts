import "server-only";
import { prisma, withTx, Prisma, type Db } from "../../db";
import { AppError, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { supplierSchema } from "@/lib/validation/suppliers";
import { nextCode } from "../catalog/service";

type Meta = { ip?: string | null; requestId?: string | null };
const ci = "insensitive" as const;

function fieldError(field: string, message: string) {
  return new AppError("VALIDATION_ERROR", message, { fieldErrors: { [field]: [message] } });
}

/** Payable per supplier from the AP ledger (positive = we owe them, negative = advance paid). */
export async function supplierBalances(db: Db, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const rows = await db.$queryRaw<{ supplierId: string; bal: string }[]>`
    SELECT l."supplierId", COALESCE(SUM(l."credit" - l."debit"), 0)::text AS bal
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
    WHERE c."systemKey" = 'AP' AND l."supplierId" = ANY(${ids}::text[]) GROUP BY l."supplierId"`;
  return new Map(rows.map((r) => [r.supplierId, r.bal]));
}

const SORTS = { companyName: "companyName", code: "code", createdAt: "createdAt" } as const;

export async function listSuppliers(q: ListQuery & { status?: string }) {
  const where: Prisma.SupplierWhereInput = {
    ...(q.search ? { OR: [
      { companyName: { contains: q.search, mode: ci } }, { code: { contains: q.search, mode: ci } },
      { contactPerson: { contains: q.search, mode: ci } }, { mobile: { contains: q.search } },
    ] } : {}),
    ...(q.status === "ACTIVE" || q.status === "INACTIVE" ? { status: q.status } : {}),
  };
  const sort = SORTS[(q.sort ?? "companyName") as keyof typeof SORTS] ?? "companyName";
  const [rows, total] = await Promise.all([
    prisma.supplier.findMany({ where, orderBy: { [sort]: q.sort ? q.dir : "asc" }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.supplier.count({ where }),
  ]);
  const bal = await supplierBalances(prisma, rows.map((r) => r.id));
  return { rows: rows.map((r) => ({ ...r, balance: bal.get(r.id) ?? "0" })), total };
}

export async function getSupplier(id: string) {
  const s = await prisma.supplier.findUnique({ where: { id } });
  if (!s) throw notFound("Supplier");
  const bal = await supplierBalances(prisma, [id]);
  return { ...s, balance: bal.get(id) ?? "0" };
}

/** Supplier ledger: every AP line with a running balance (credit increases what we owe). */
export async function supplierLedger(id: string, from?: string, to?: string) {
  const supplier = await getSupplier(id);
  const opening = from
    ? await prisma.$queryRaw<{ bal: string }[]>`
        SELECT COALESCE(SUM(l."credit" - l."debit"), 0)::text AS bal FROM "journal_entry_lines" l
        JOIN "chart_of_accounts" c ON c."id" = l."accountId"
        WHERE c."systemKey" = 'AP' AND l."supplierId" = ${id} AND l."date" < ${from}::date`
    : [{ bal: "0" }];
  const lines = await prisma.journalLine.findMany({
    where: {
      supplierId: id, account: { systemKey: "AP" },
      ...(from || to ? { date: { ...(from ? { gte: new Date(`${from}T00:00:00Z`) } : {}), ...(to ? { lte: new Date(`${to}T00:00:00Z`) } : {}) } } : {}),
    },
    include: { journalEntry: { select: { entryNo: true, source: true, sourceId: true, narration: true, status: true } } },
    orderBy: [{ date: "asc" }, { journalEntry: { createdAt: "asc" } }, { lineNo: "asc" }],
  });
  let running = new Prisma.Decimal(opening[0].bal);
  const rows = lines.map((l) => {
    running = running.plus(l.credit).minus(l.debit);
    return { id: l.id, date: l.date, entryNo: l.journalEntry.entryNo, source: l.journalEntry.source, sourceId: l.journalEntry.sourceId, narration: l.journalEntry.narration, debit: l.debit.toString(), credit: l.credit.toString(), balance: running.toString() };
  });
  return { supplier, opening: opening[0].bal, rows, closing: running.toString() };
}

async function assertUnique(db: Db, v: { code: string | null; companyName: string; mobile: string }, selfId?: string) {
  const not = selfId ? { NOT: { id: selfId } } : {};
  if (v.code && (await db.supplier.findFirst({ where: { code: v.code, ...not } }))) throw fieldError("code", "Another supplier already uses this code");
  const dup = await db.supplier.findFirst({ where: { companyName: { equals: v.companyName, mode: ci }, ...not } });
  if (dup) throw fieldError("companyName", `Supplier "${dup.companyName}" already exists (${dup.code})`);
}

export async function createSupplier(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(supplierSchema, raw);
  return withTx(async (tx) => {
    await assertUnique(tx, v);
    const code = v.code ?? (await nextCode(tx, "supplier_code_seq", "S", async (c) => !!(await tx.supplier.findUnique({ where: { code: c } }))));
    const s = await tx.supplier.create({ data: { ...v, code } });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "Supplier", entityId: s.id, after: s, ...meta });
    return s;
  });
}

export async function updateSupplier(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(supplierSchema, raw);
  return withTx(async (tx) => {
    const before = await tx.supplier.findUnique({ where: { id } });
    if (!before) throw notFound("Supplier");
    await assertUnique(tx, v, id);
    const after = await tx.supplier.update({ where: { id }, data: { ...v, code: v.code ?? before.code } });
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "Supplier", entityId: id, before, after, ...meta });
    return after;
  });
}

export async function deleteSupplier(actor: AuthContext, id: string, meta: Meta) {
  const before = await prisma.supplier.findUnique({ where: { id } });
  if (!before) throw notFound("Supplier");
  const used = (await prisma.purchase.count({ where: { supplierId: id } })) + (await prisma.journalLine.count({ where: { supplierId: id } }));
  if (used) throw rule("This supplier has purchases or ledger entries and cannot be deleted. Set it to Inactive instead.");
  await withTx(async (tx) => {
    await tx.supplier.delete({ where: { id } });
    await audit(tx, { userId: actor.user.id, action: "DELETE", entity: "Supplier", entityId: id, before, ...meta });
  });
  return { id };
}

export async function supplierOptions(search?: string) {
  return prisma.supplier.findMany({
    where: { status: "ACTIVE", ...(search ? { OR: [{ companyName: { contains: search, mode: ci } }, { code: { contains: search, mode: ci } }, { mobile: { contains: search } }] } : {}) },
    select: { id: true, code: true, companyName: true },
    orderBy: { companyName: "asc" },
    take: 50,
  });
}
