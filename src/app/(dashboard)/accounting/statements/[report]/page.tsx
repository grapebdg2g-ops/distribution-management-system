import { Fragment } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Download } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { prisma } from "@/server/db";
import { assertReportAccess, defaults, isReport, REPORTS, runReport, type ReportKey } from "@/server/modules/accounting/reports";
import type { balanceSheet, cashFlow, cashPosition, generalLedger, profitLoss, supplierStatement, trialBalance } from "@/server/modules/accounting/statements";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Alert } from "@/components/ui/alert";
import { AsOfDate, DateRange, FilterSelect } from "@/components/ui/filters";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { PrintButton } from "../../../purchases/purchase-actions";

export const metadata = { title: "Statement" };

const AS_OF = new Set<ReportKey>(["trial-balance", "balance-sheet", "cash-position"]);

/** Where a journal entry's document can be opened (drill-down from the ledger). */
const SOURCE_LINKS: Record<string, (id: string) => string> = {
  SALE: (id) => `/sales/${id}`, SALES_RETURN: (id) => `/sales/returns/${id}`, CUSTOMER_COLLECTION: (id) => `/sales/collections/${id}`,
  PURCHASE: (id) => `/purchases/${id}`, PURCHASE_RETURN: (id) => `/purchases/returns/${id}`, SUPPLIER_PAYMENT: () => "/purchases/payments",
  STOCK_ADJUSTMENT: (id) => `/stock/adjustments/${id}`, VOUCHER: (id) => `/accounting/vouchers/${id}`,
  EXPENSE: (id) => `/accounting/expenses/${id}`, INCOME: (id) => `/accounting/income/${id}`,
};
/** Salary documents, linked only for salary:VIEW holders (masked viewers never receive these rows, Step 6e). */
const SALARY_LINKS: Record<string, (id: string) => string> = {
  SALARY: (id) => `/salary/${id}`, SALARY_PAYMENT: (id) => `/salary/payments/${id}`,
};

const n = (v: string) => formatBDT(v, { symbol: false });

export default async function StatementPage({ params, searchParams }: { params: Promise<{ report: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("reports");
  if (!allowed) return <AccessDenied />;
  const { report } = await params;
  if (!isReport(report)) notFound();
  try { assertReportAccess(auth, report, false); } catch { return <AccessDenied />; }
  const sp = await searchParams;
  const p = { asOf: sp.asOf, from: sp.from, to: sp.to, accountId: sp.accountId, moneyAccountId: sp.moneyAccountId, supplierId: sp.supplierId };
  const d = defaults(p);

  const [accounts, moneyAccounts, suppliers] = await Promise.all([
    report === "general-ledger" ? prisma.chartOfAccount.findMany({ where: { isGroup: false }, select: { id: true, code: true, name: true }, orderBy: { code: "asc" } }) : [],
    report === "cashbook" ? prisma.moneyAccount.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }) : [],
    report === "supplier-statement" ? prisma.supplier.findMany({ select: { id: true, code: true, companyName: true }, orderBy: { companyName: "asc" } }) : [],
  ]);

  let data: unknown = null;
  let problem: string | null = null;
  try { data = await runReport(report, p, auth); } catch (e) {
    if (e instanceof AppError && (e.code === "VALIDATION_ERROR" || e.code === "NOT_FOUND")) problem = e.message; else throw e;
  }
  const qs = new URLSearchParams(Object.entries({ ...p, asOf: AS_OF.has(report) ? d.asOf : undefined, from: AS_OF.has(report) ? undefined : d.from, to: AS_OF.has(report) ? undefined : d.to }).filter(([, v]) => v) as [string, string][]);
  qs.set("format", "csv");

  return (
    <>
      <PageHeader title={REPORTS[report]}
        description={<span><Link href="/accounting/statements" className="text-brand-700 hover:underline print:hidden">← Statements</Link><span className="hidden print:inline">{AS_OF.has(report) ? `As at ${formatDate(d.asOf)}` : `${formatDate(d.from)} to ${formatDate(d.to)}`}</span></span>}
        actions={<div className="flex gap-2 print:hidden">
          <PrintButton />
          {can(auth, "reports", "EXPORT") && data !== null && <a href={`/api/v1/accounting/reports/${report}?${qs}`} className="inline-flex h-10 items-center gap-2 rounded-lg px-4 text-sm font-medium text-zinc-700 ring-1 ring-zinc-200 hover:bg-zinc-50"><Download className="h-4 w-4" />Export CSV</a>}
        </div>} />
      <Card className="mb-4 print:hidden">
        <div className="flex flex-wrap items-center gap-3 p-3">
          {AS_OF.has(report) ? <AsOfDate /> : <DateRange />}
          {report === "general-ledger" && <FilterSelect name="accountId" label="Account" options={accounts.map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }))} />}
          {report === "cashbook" && <FilterSelect name="moneyAccountId" label="Account" options={moneyAccounts.map((a) => ({ value: a.id, label: a.name }))} />}
          {report === "supplier-statement" && <FilterSelect name="supplierId" label="Supplier" options={suppliers.map((s) => ({ value: s.id, label: `${s.companyName} (${s.code})` }))} />}
          <span className="text-sm text-zinc-500">{AS_OF.has(report) ? `As at ${formatDate(d.asOf)}` : `${formatDate(d.from)} to ${formatDate(d.to)}`}</span>
        </div>
      </Card>
      {problem && <Alert tone="info">{problem}</Alert>}
      {data !== null && <Body report={report} data={data} salaryLinks={can(auth, "salary", "VIEW")} />}
    </>
  );
}

function Body({ report, data, salaryLinks }: { report: ReportKey; data: unknown; salaryLinks: boolean }) {
  switch (report) {
    case "trial-balance": return <TrialBalanceView t={data as Awaited<ReturnType<typeof trialBalance>>} />;
    case "general-ledger": case "cashbook": return <LedgerView g={data as Awaited<ReturnType<typeof generalLedger>>} salaryLinks={salaryLinks} />;
    case "profit-loss": return <ProfitLossView p={data as Awaited<ReturnType<typeof profitLoss>>} />;
    case "balance-sheet": return <BalanceSheetView b={data as Awaited<ReturnType<typeof balanceSheet>>} />;
    case "cash-flow": return <CashFlowView c={data as Awaited<ReturnType<typeof cashFlow>>} />;
    case "cash-position": return <CashPositionView c={data as Awaited<ReturnType<typeof cashPosition>>} />;
    case "supplier-statement": return <SupplierView s={data as Awaited<ReturnType<typeof supplierStatement>>} />;
    default: return <RegisterView report={report} r={data as { rows: { id: string; date: string; no: string; type: string; detail: string; reference: string; amount: string; status: string }[] }} />;
  }
}

function TrialBalanceView({ t }: { t: Awaited<ReturnType<typeof trialBalance>> }) {
  return (
    <Card>
      {!t.balanced && <Alert tone="error" className="m-3">Debits and credits do not agree. Run the ledger check (db:verify) and contact support.</Alert>}
      <Table>
        <THead><tr><Th>Code</Th><Th>Account</Th><Th>Type</Th><Th align="right">Debit (৳)</Th><Th align="right">Credit (৳)</Th></tr></THead>
        <TBody>
          {t.lines.length === 0 && <EmptyRow colSpan={5}>No entries up to this date.</EmptyRow>}
          {t.lines.map((l) => (
            <tr key={l.id}>
              <Td className="font-mono text-xs">{l.code}</Td>
              <Td><Link href={`/accounting/statements/general-ledger?accountId=${l.id}&to=${t.asOf}`} className="hover:text-brand-700 hover:underline print:no-underline">{l.name}</Link></Td>
              <Td className="text-xs lowercase text-zinc-500">{l.type}</Td>
              <Td align="right">{l.debit !== "0.00" ? n(l.debit) : ""}</Td>
              <Td align="right">{l.credit !== "0.00" ? n(l.credit) : ""}</Td>
            </tr>
          ))}
          <tr className="font-semibold"><Td colSpan={3}>Total</Td><Td align="right">{n(t.totalDebit)}</Td><Td align="right">{n(t.totalCredit)}</Td></tr>
        </TBody>
      </Table>
    </Card>
  );
}

function LedgerView({ g, salaryLinks }: { g: Awaited<ReturnType<typeof generalLedger>>; salaryLinks: boolean }) {
  return (
    <Card>
      <CardHeader title={`${g.account.code} ${g.account.name}`} />
      <Table>
        <THead><tr><Th>Date</Th><Th>Entry</Th><Th>Narration</Th><Th>Party</Th><Th align="right">Debit (৳)</Th><Th align="right">Credit (৳)</Th><Th align="right">Balance (৳)</Th></tr></THead>
        <TBody>
          <tr className="bg-zinc-50"><Td colSpan={6}>Opening balance</Td><Td align="right">{n(g.opening)}</Td></tr>
          {g.rows.length === 0 && <EmptyRow colSpan={7}>No entries in this period.</EmptyRow>}
          {g.rows.map((r) => {
            const href = r.sourceId ? (SOURCE_LINKS[r.source] ?? (salaryLinks ? SALARY_LINKS[r.source] : undefined))?.(r.sourceId) : undefined;
            return (
              <tr key={r.id}>
                <Td>{formatDate(r.date)}</Td>
                <Td className="font-mono text-xs">{href ? <Link href={href} className="text-brand-700 hover:underline">{r.entryNo}</Link> : (r.entryNo || "—")}</Td>
                <Td className="max-w-md">{"restricted" in r && r.restricted ? <span className="italic text-zinc-500">{r.narration}</span> : r.narration}{r.memo && <div className="text-xs text-zinc-500">{r.memo}</div>}</Td>
                <Td>{r.party}</Td>
                <Td align="right">{r.debit !== "0.00" ? n(r.debit) : ""}</Td>
                <Td align="right">{r.credit !== "0.00" ? n(r.credit) : ""}</Td>
                <Td align="right">{n(r.balance)}</Td>
              </tr>
            );
          })}
          <tr className="font-semibold"><Td colSpan={4}>Closing balance</Td><Td align="right">{n(g.totalDebit)}</Td><Td align="right">{n(g.totalCredit)}</Td><Td align="right">{n(g.closing)}</Td></tr>
        </TBody>
      </Table>
    </Card>
  );
}

function AmountRows({ lines }: { lines: { id: string; code: string; name: string; amount: string }[] }) {
  return <>{lines.map((l) => <tr key={l.id}><Td className="pl-8"><span className="font-mono text-xs text-zinc-500">{l.code}</span> {l.name}</Td><Td align="right">{n(l.amount)}</Td></tr>)}</>;
}

function ProfitLossView({ p }: { p: Awaited<ReturnType<typeof profitLoss>> }) {
  return (
    <Card>
      <Table>
        <THead><tr><Th>Item</Th><Th align="right">Amount (৳)</Th></tr></THead>
        <TBody>
          {p.sections.map((s) => (
            <Fragment key={s.key}>
              <SectionRows title={s.title} total={s.total}><AmountRows lines={s.lines} /></SectionRows>
              {s.key === "costOfSales" && <tr className="bg-brand-50 font-semibold"><Td>Gross profit</Td><Td align="right">{n(p.grossProfit)}</Td></tr>}
            </Fragment>
          ))}
          <tr className="bg-brand-50 text-base font-semibold"><Td>{p.netProfit.startsWith("-") ? "Net loss" : "Net profit"}</Td><Td align="right">{n(p.netProfit)}</Td></tr>
        </TBody>
      </Table>
    </Card>
  );
}

function SectionRows({ title, total, children }: { title: string; total: string; children: React.ReactNode }) {
  return <>
    <tr className="bg-zinc-50"><Td colSpan={2} className="font-semibold">{title}</Td></tr>
    {children}
    <tr className="font-medium"><Td className="pl-4">Total {title.toLowerCase()}</Td><Td align="right">{n(total)}</Td></tr>
  </>;
}

function BalanceSheetView({ b }: { b: Awaited<ReturnType<typeof balanceSheet>> }) {
  const block = (title: string, groups: typeof b.assets.groups, total: string, extra?: React.ReactNode) => (
    <>
      <tr className="bg-zinc-50"><Td colSpan={2} className="font-semibold">{title}</Td></tr>
      {groups.map((g) => (
        <GroupRows key={g.code} g={g} />
      ))}
      {extra}
      <tr className="font-semibold"><Td>Total {title.toLowerCase()}</Td><Td align="right">{n(total)}</Td></tr>
    </>
  );
  return (
    <Card>
      {!b.balanced && <Alert tone="error" className="m-3">Assets do not equal liabilities and equity. Run the ledger check (db:verify).</Alert>}
      <Table>
        <THead><tr><Th>Item</Th><Th align="right">Amount (৳)</Th></tr></THead>
        <TBody>
          {block("Assets", b.assets.groups, b.assets.total)}
          {block("Liabilities", b.liabilities.groups, b.liabilities.total)}
          {block("Equity", b.equity.groups, b.equity.total, <tr><Td className="pl-8">Profit not yet closed (income less expenses)</Td><Td align="right">{n(b.equity.profitNotClosed)}</Td></tr>)}
          <tr className="bg-brand-50 font-semibold"><Td>Total liabilities and equity</Td><Td align="right">{n(b.totalLiabilitiesAndEquity)}</Td></tr>
        </TBody>
      </Table>
    </Card>
  );
}

function GroupRows({ g }: { g: { code: string; name: string; lines: { id: string; code: string; name: string; amount: string }[]; total: string } }) {
  return <>
    <tr><Td className="pl-4 font-medium">{g.name}</Td><Td /></tr>
    <AmountRows lines={g.lines} />
    <tr><Td className="pl-4 text-zinc-600">Total {g.name}</Td><Td align="right" className="font-medium">{n(g.total)}</Td></tr>
  </>;
}

function CashFlowView({ c }: { c: Awaited<ReturnType<typeof cashFlow>> }) {
  const sections = [["operating", "Operating activities"], ["investing", "Investing activities"], ["financing", "Financing activities"], ["unclassified", "Unclassified"]] as const;
  return (
    <Card>
      {!c.reconciles && <Alert tone="error" className="m-3">The movement does not reconcile to the closing balance. Run the ledger check (db:verify).</Alert>}
      <Table>
        <THead><tr><Th>Item</Th><Th align="right">Amount (৳)</Th></tr></THead>
        <TBody>
          <tr className="font-medium"><Td>Opening cash, bank and mobile balance</Td><Td align="right">{n(c.opening)}</Td></tr>
          {sections.map(([k, title]) => (
            <SectionBlock key={k} title={title} items={c[k].items} total={c[k].total} note={k === "unclassified" ? "Entries whose other side is not income, expense, receivables, payables, fixed assets, capital, drawings or loans (for example opening balances and advances)." : undefined} />
          ))}
          <tr className="font-semibold"><Td>Net change</Td><Td align="right">{n(c.netChange)}</Td></tr>
          <tr className="bg-brand-50 font-semibold"><Td>Closing cash, bank and mobile balance</Td><Td align="right">{n(c.closing)}</Td></tr>
        </TBody>
      </Table>
      <p className="p-3 text-xs text-zinc-500">Transfers between your own cash, bank and mobile accounts are not shown: they do not change the total.</p>
    </Card>
  );
}

function SectionBlock({ title, items, total, note }: { title: string; items: { label: string; amount: string }[]; total: string; note?: string }) {
  return <>
    <tr className="bg-zinc-50"><Td colSpan={2} className="font-semibold">{title}{note && <div className="text-xs font-normal text-zinc-500">{note}</div>}</Td></tr>
    {items.length === 0 && <tr><Td className="pl-8 text-zinc-400">None</Td><Td /></tr>}
    {items.map((i) => <tr key={i.label}><Td className="pl-8">{i.label}</Td><Td align="right">{n(i.amount)}</Td></tr>)}
    <tr className="font-medium"><Td className="pl-4">Net cash from {title.toLowerCase()}</Td><Td align="right">{n(total)}</Td></tr>
  </>;
}

function CashPositionView({ c }: { c: Awaited<ReturnType<typeof cashPosition>> }) {
  return (
    <Card>
      <Table>
        <THead><tr><Th>Code</Th><Th>Account</Th><Th>Kind</Th><Th align="right">Balance (৳)</Th></tr></THead>
        <TBody>
          {c.rows.map((r) => (
            <tr key={r.id}>
              <Td className="font-mono text-xs">{r.code}</Td>
              <Td><Link href={`/accounting/statements/cashbook?moneyAccountId=${r.id}&to=${c.asOf}`} className="hover:text-brand-700 hover:underline">{r.name}</Link>{!r.isActive && <span className="ml-2 text-xs text-zinc-400">(inactive)</span>}</Td>
              <Td className="text-xs">{r.kind === "MOBILE_BANKING" ? "Mobile banking" : r.kind.toLowerCase()}</Td>
              <Td align="right" className={r.balance.startsWith("-") ? "text-red-600" : undefined}>{n(r.balance)}</Td>
            </tr>
          ))}
          <tr className="font-semibold"><Td colSpan={3}>Total</Td><Td align="right">{n(c.total)}</Td></tr>
        </TBody>
      </Table>
    </Card>
  );
}

function SupplierView({ s }: { s: Awaited<ReturnType<typeof supplierStatement>> }) {
  return (
    <Card>
      <CardHeader title={`${s.supplier.companyName} (${s.supplier.code})`} />
      <Table>
        <THead><tr><Th>Date</Th><Th>Entry</Th><Th>Narration</Th><Th align="right">Debit (৳)</Th><Th align="right">Credit (৳)</Th><Th align="right">We owe (৳)</Th></tr></THead>
        <TBody>
          <tr className="bg-zinc-50"><Td colSpan={5}>Opening balance</Td><Td align="right">{n(s.opening)}</Td></tr>
          {s.rows.length === 0 && <EmptyRow colSpan={6}>No entries in this period.</EmptyRow>}
          {s.rows.map((r) => {
            const href = r.sourceId ? SOURCE_LINKS[r.source]?.(r.sourceId) : undefined;
            return (
              <tr key={r.id}>
                <Td>{formatDate(r.date)}</Td>
                <Td className="font-mono text-xs">{href ? <Link href={href} className="text-brand-700 hover:underline">{r.entryNo}</Link> : r.entryNo}</Td>
                <Td className="max-w-md">{r.narration}</Td>
                <Td align="right">{r.debit !== "0.00" ? n(r.debit) : ""}</Td>
                <Td align="right">{r.credit !== "0.00" ? n(r.credit) : ""}</Td>
                <Td align="right">{n(r.balance)}</Td>
              </tr>
            );
          })}
          <tr className="font-semibold"><Td colSpan={5}>Closing balance</Td><Td align="right">{n(s.closing)}</Td></tr>
        </TBody>
      </Table>
    </Card>
  );
}

function RegisterView({ report, r }: { report: ReportKey; r: { rows: { id: string; date: string; no: string; type: string; detail: string; reference: string; amount: string; status: string }[] } }) {
  const base = report === "voucher-register" ? "/accounting/vouchers" : report === "expense-register" ? "/accounting/expenses" : "/accounting/income";
  return (
    <Card>
      <Table>
        <THead><tr><Th>Date</Th><Th>Number</Th><Th>{report === "voucher-register" ? "Type" : "Category"}</Th><Th>Details</Th><Th>Reference</Th><Th align="right">Amount (৳)</Th><Th>Status</Th></tr></THead>
        <TBody>
          {r.rows.length === 0 && <EmptyRow colSpan={7}>Nothing in this period.</EmptyRow>}
          {r.rows.map((x) => (
            <tr key={x.id}>
              <Td>{formatDate(x.date)}</Td>
              <Td className="font-mono text-xs"><Link href={`${base}/${x.id}`} className="text-brand-700 hover:underline">{x.no}</Link></Td>
              <Td>{x.type}</Td>
              <Td className="max-w-md">{x.detail}</Td>
              <Td>{x.reference}</Td>
              <Td align="right">{n(x.amount)}</Td>
              <Td className="text-xs lowercase">{x.status}</Td>
            </tr>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}
