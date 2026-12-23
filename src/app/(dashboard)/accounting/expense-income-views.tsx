import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listQuery } from "@/server/http/handler";
import { AppError } from "@/server/errors";
import { categoryOptions, getExpenseIncome, listCategories, listExpenseIncome, type ExpenseIncomeKind } from "@/server/modules/accounting/expenses";
import { accountOptions } from "@/server/modules/accounting/coa";
import { moneyAccountOptions } from "@/server/modules/purchases/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { DateRange, FilterSelect, SearchBox } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { AttachmentsCard } from "@/app/(dashboard)/attachments-card";
import { Alert } from "@/components/ui/alert";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { PrintButton } from "../purchases/purchase-actions";
import { AccountingReverseDialog, CategoryDialog, ExpenseIncomeDialog } from "./doc-actions";

const TEXT = {
  EXPENSE: { title: "Expenses", one: "Expense", path: "/accounting/expenses", account: "Paid from", empty: "No expenses." },
  INCOME: { title: "Other income", one: "Income", path: "/accounting/income", account: "Received into", empty: "No other income." },
} as const;

type SP = Record<string, string | undefined>;

export async function ExpenseIncomeListPage({ kind, searchParams }: { kind: ExpenseIncomeKind; searchParams: Promise<SP> }) {
  const { auth, allowed } = await pageAccess("accounting");
  if (!allowed) return <AccessDenied />;
  const t = TEXT[kind];
  const params = await searchParams;
  const q = listQuery.parse(params);
  const [{ rows, total, postedTotal }, categories, accounts] = await Promise.all([
    listExpenseIncome(kind, { ...q, from: params.from, to: params.to, categoryId: params.categoryId, moneyAccountId: params.moneyAccountId, status: params.status }),
    categoryOptions(kind), moneyAccountOptions(),
  ]);
  const canRecord = can(auth, "accounting", "CREATE") && can(auth, "accounting", "POST");
  return (
    <>
      <PageHeader title={t.title}
        description={kind === "EXPENSE" ? "Day-to-day costs paid from cash, bank or mobile accounts. Each one posts when saved." : "Income other than sales (e.g. commission received, scrap sales). Each one posts when saved."}
        actions={canRecord && <ExpenseIncomeDialog kind={kind} categories={categories} accounts={accounts} />} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Number, reference, description" />
          <FilterSelect name="categoryId" label="Category" options={categories.map((c) => ({ value: c.id, label: c.name }))} />
          <FilterSelect name="moneyAccountId" label="Account" options={accounts.map((a) => ({ value: a.id, label: a.name }))} />
          <FilterSelect name="status" label="Status" options={[{ value: "POSTED", label: "Posted" }, { value: "REVERSED", label: "Reversed" }]} />
          <DateRange />
          <div className="ml-auto text-sm text-zinc-600">Posted total: <span className="font-semibold text-zinc-900">{formatBDT(postedTotal)}</span></div>
        </div>
        <Table>
          <THead><tr><Th>Date</Th><Th>Number</Th><Th>Category</Th><Th>{t.account}</Th><Th>Description</Th><Th align="right">Amount (৳)</Th><Th>Status</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={7}>{t.empty}</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td>{formatDate(r.date)}</Td>
                <Td className="font-mono text-xs"><Link href={`${t.path}/${r.id}`} className="text-brand-700 hover:underline">{r.no}</Link>{r.reference && <div className="font-sans text-zinc-500">Ref {r.reference}</div>}</Td>
                <Td>{r.category}</Td>
                <Td>{r.moneyAccount}</Td>
                <Td className="max-w-xs truncate">{r.description}</Td>
                <Td align="right">{formatBDT(r.amount, { symbol: false })}</Td>
                <Td><Badge tone={r.status === "POSTED" ? "green" : "red"}>{r.status.toLowerCase()}</Badge></Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath={t.path} />
      </Card>
    </>
  );
}

export async function ExpenseIncomeDetailPage({ kind, id }: { kind: ExpenseIncomeKind; id: string }) {
  const { auth, allowed } = await pageAccess("accounting");
  if (!allowed) return <AccessDenied />;
  const t = TEXT[kind];
  const d = await getExpenseIncome(kind, id).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const canReverse = d.status === "POSTED" && can(auth, "accounting", "APPROVE") && d.reversalRule && !d.reversalRule.pendingApprovalId;
  return (
    <>
      <PageHeader title={`${t.one} ${d.no}`} description={<Link href={t.path} className="text-brand-700 hover:underline print:hidden">← {t.title}</Link>}
        actions={<div className="flex gap-2 print:hidden">
          <PrintButton />
          {canReverse && <AccountingReverseDialog path={`/api/v1/${kind === "EXPENSE" ? "expenses" : "incomes"}/${d.id}/reverse`} what={d.no} needsApproval={d.reversalRule!.needsApproval} threshold={d.reversalRule!.threshold} />}
        </div>} />
      {d.reversalRule?.pendingApprovalId && <Alert tone="warning" className="mb-4 print:hidden">A reversal of this {t.one.toLowerCase()} is waiting for approval. <Link href="/accounting/approvals" className="underline">Open approvals</Link></Alert>}
      <Card>
        <CardHeader title={<span className="flex items-center gap-2">{d.no} <Badge tone={d.status === "POSTED" ? "green" : "red"}>{d.status.toLowerCase()}</Badge></span>} />
        <dl className="grid gap-x-8 gap-y-3 p-4 text-sm sm:grid-cols-2">
          <Item label="Date">{formatDate(d.date)}</Item>
          <Item label="Amount"><span className="text-base font-semibold">{formatBDT(d.amount)}</span></Item>
          <Item label="Category">{d.category.name} <span className="text-zinc-500">({d.category.coa.code} · {d.category.coa.name})</span></Item>
          <Item label={t.account}>{d.moneyAccount.name}</Item>
          <Item label="Reference">{d.reference || "—"}</Item>
          <Item label="Description">{d.description || "—"}</Item>
          <Item label="Journal entry"><span className="font-mono text-xs">{d.journalEntry.entryNo}</span></Item>
          <Item label="Recorded by">{d.createdBy ?? "—"} · {formatDate(d.createdAt)}</Item>
          {d.status === "REVERSED" && <>
            <Item label="Reversed by">{d.reversedBy ?? "—"}{d.reversal && <> · entry <span className="font-mono text-xs">{d.reversal.entryNo}</span> dated {formatDate(d.reversal.date)}</>}</Item>
            <Item label="Reversal reason">{d.reversalReason}</Item>
          </>}
        </dl>
      </Card>
      <AttachmentsCard auth={auth} entity={kind} entityId={d.id} status={d.status} />
    </>
  );
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">{label}</dt><dd className="mt-0.5 text-zinc-900">{children}</dd></div>;
}

export async function CategoriesPage({ kind }: { kind: ExpenseIncomeKind }) {
  const { auth, allowed } = await pageAccess("accounting");
  if (!allowed) return <AccessDenied />;
  const rows = await listCategories(kind);
  const accounts = await accountOptions(kind === "EXPENSE" ? "expense-category" : "income-category", rows.map((r) => r.coaId));
  const canEdit = can(auth, "accounting", "EDIT");
  const title = kind === "EXPENSE" ? "Expense categories" : "Income categories";
  return (
    <>
      <PageHeader title={title} description="Each category posts to one ledger account. Add a new ledger account in the Chart of Accounts first if you need one."
        actions={canEdit && <CategoryDialog kind={kind} accounts={accounts} />} />
      <Card>
        <Table>
          <THead><tr><Th>Name</Th><Th>Ledger account</Th><Th align="right">Entries</Th><Th>Status</Th>{canEdit && <Th align="right">Actions</Th>}</tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={5}>No categories.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="font-medium">{r.name}</Td>
                <Td><span className="font-mono text-xs">{r.coaCode}</span> {r.coaName}</Td>
                <Td align="right">{r.used}</Td>
                <Td><Badge tone={r.isActive ? "green" : "gray"}>{r.isActive ? "active" : "inactive"}</Badge></Td>
                {canEdit && <Td align="right"><CategoryDialog kind={kind} accounts={accounts} category={{ id: r.id, name: r.name, coaId: r.coaId, isActive: r.isActive }} /></Td>}
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
