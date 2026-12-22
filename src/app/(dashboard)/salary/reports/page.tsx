import Link from "next/link";
import { Download } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { prisma } from "@/server/db";
import { isSalaryReport, runSalaryReport, SALARY_REPORTS, type SalaryReportKey, type componentsReport, type employeeHistoryReport, type payableReport, type paymentsReport, type payroll6100Report } from "@/server/modules/salary/reports";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Alert } from "@/components/ui/alert";
import { AsOfDate, DateRange, FilterSelect } from "@/components/ui/filters";
import { cn } from "@/lib/cn";
import { formatBDT } from "@/lib/money";
import { formatDate, todayISO } from "@/lib/dates";
import { monthLabel } from "@/lib/salary-calc";
import { PrintButton } from "../../purchases/purchase-actions";
import { SalaryTabs, SheetStatusBadge } from "../tabs";

export const metadata = { title: "Salary reports" };

const n = (v: string) => formatBDT(v, { symbol: false });
const KEYS = Object.keys(SALARY_REPORTS) as SalaryReportKey[];
const MONTH_RANGE = new Set<SalaryReportKey>(["employee-history", "components", "payroll-6100"]);

/** Phase 5 Step 6e (docs/PHASE5_STEP6E_PLAN.md §5): salary reports (salary:VIEW; CSV salary:EXPORT, audited). */
export default async function SalaryReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("salary");
  if (!allowed) return <AccessDenied />;
  const sp = await searchParams;
  const report: SalaryReportKey = sp.report && isSalaryReport(sp.report) ? sp.report : "payable";
  const p = { asOf: sp.asOf, from: sp.from, to: sp.to, employeeId: sp.employeeId, moneyAccountId: sp.moneyAccountId, type: sp.type };
  const [employees, accounts] = await Promise.all([
    prisma.employee.findMany({ where: { salaryLines: { some: {} } }, select: { id: true, code: true, name: true }, orderBy: { code: "asc" } }),
    report === "payments" ? prisma.moneyAccount.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }) : Promise.resolve([]),
  ]);
  let data: unknown = null;
  let problem: string | null = null;
  try { data = await runSalaryReport(report, p); } catch (e) {
    if (e instanceof AppError && e.code === "VALIDATION_ERROR") problem = e.message; else throw e;
  }
  const thisMonth = todayISO().slice(0, 7);
  const monthOpts = Array.from({ length: 36 }, (_, i) => {
    const [y, m] = thisMonth.split("-").map(Number);
    const t = y * 12 + (m - 1) - i;
    const v = `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
    return { value: v, label: monthLabel(`${v}-01`) };
  });
  const qs = new URLSearchParams(Object.entries(p).filter(([, v]) => v) as [string, string][]);
  qs.set("format", "csv");
  return (
    <>
      <PageHeader title="Salary reports" description="Worked out from salary sheets, payments, reversals and the ledger at the time of asking. At most 24 months per report."
        actions={<div className="flex gap-2 print:hidden">
          <PrintButton />
          {can(auth, "salary", "EXPORT") && data !== null && <a href={`/api/v1/salary/reports/${report}?${qs}`} className="inline-flex h-10 items-center gap-2 rounded-lg px-4 text-sm font-medium text-zinc-700 ring-1 ring-zinc-200 hover:bg-zinc-50"><Download className="h-4 w-4" />Export CSV</a>}
        </div>} />
      <SalaryTabs active="reports" />
      <div className="mb-3 flex flex-wrap gap-2 print:hidden">
        {KEYS.map((k) => <Link key={k} href={`/salary/reports?report=${k}`} className={cn("rounded-lg px-3 py-1.5 text-sm font-medium", report === k ? "bg-brand-600 text-white" : "text-zinc-600 hover:bg-zinc-100")}>{SALARY_REPORTS[k]}</Link>)}
      </div>
      <Card className="mb-4 print:hidden">
        <div className="flex flex-wrap items-center gap-3 p-3">
          {report === "payable" && <AsOfDate />}
          {report === "payments" && <DateRange />}
          {(MONTH_RANGE.has(report) || report === "payable") && <>
            <FilterSelect name="from" label="From month" options={monthOpts} />
            <FilterSelect name="to" label="To month" options={monthOpts} />
          </>}
          {report !== "payroll-6100" && <FilterSelect name="employeeId" label="Employee" options={employees.map((e) => ({ value: e.id, label: `${e.code} ${e.name}` }))} />}
          {report === "payments" && <FilterSelect name="moneyAccountId" label="Account" options={accounts.map((a) => ({ value: a.id, label: a.name }))} />}
          {report === "components" && <FilterSelect name="type" label="Type" options={[{ value: "ALLOWANCE", label: "Allowances" }, { value: "DEDUCTION", label: "Deductions" }]} />}
        </div>
      </Card>
      <h2 className="mb-2 hidden text-lg font-semibold print:block">{SALARY_REPORTS[report]}</h2>
      {problem && <Alert tone="info">{problem}</Alert>}
      {data !== null && report === "payable" && <Payable r={data as Awaited<ReturnType<typeof payableReport>>} />}
      {data !== null && report === "payments" && <Payments r={data as Awaited<ReturnType<typeof paymentsReport>>} />}
      {data !== null && report === "employee-history" && <History r={data as Awaited<ReturnType<typeof employeeHistoryReport>>} />}
      {data !== null && report === "components" && <Components r={data as Awaited<ReturnType<typeof componentsReport>>} />}
      {data !== null && report === "payroll-6100" && <Payroll r={data as Awaited<ReturnType<typeof payroll6100Report>>} />}
    </>
  );
}

const SheetLink = ({ id, no }: { id: string; no: string }) => <Link href={`/salary/${id}`} className="font-mono text-xs text-brand-700 hover:underline">{no}</Link>;

function Payable({ r }: { r: Awaited<ReturnType<typeof payableReport>> }) {
  return (
    <Card>
      <CardHeader title={`Unpaid salary as at ${formatDate(r.asOf)}`} />
      {r.reconciles === false && <Alert tone="error" className="m-3">The unpaid total does not agree with Salaries Payable (Payroll). Run the ledger check (db:verify).</Alert>}
      <Table>
        <THead><tr><Th>Employee</Th><Th>Month</Th><Th>Sheet</Th><Th align="right">Net (৳)</Th><Th align="right">Paid (৳)</Th><Th align="right">Reversed (৳)</Th><Th align="right">Unpaid (৳)</Th></tr></THead>
        <TBody>
          {r.rows.length === 0 && <EmptyRow colSpan={7}>No unpaid salary.</EmptyRow>}
          {r.rows.map((x) => (
            <tr key={x.lineId}>
              <Td>{x.employee.name}<span className="block font-mono text-xs text-zinc-500">{x.employee.code}</span></Td>
              <Td>{x.monthLabel}</Td><Td><SheetLink id={x.sheetId} no={x.sheetNo} /></Td>
              <Td align="right">{n(x.net)}</Td><Td align="right">{n(x.paid)}</Td><Td align="right">{n(x.reversed)}</Td><Td align="right" className="font-medium">{n(x.unpaid)}</Td>
            </tr>
          ))}
          <tr className="font-semibold"><Td colSpan={6}>Total unpaid</Td><Td align="right">{n(r.total)}</Td></tr>
          {r.ledger !== null && <tr className="text-zinc-600"><Td colSpan={6}>2410 Salaries Payable (Payroll) balance{r.employeeId ? " for this employee" : ""}</Td><Td align="right">{n(r.ledger)}</Td></tr>}
        </TBody>
      </Table>
      {r.ledger === null && <p className="p-3 text-xs text-zinc-500">A month filter is applied, so the total is not compared with the ledger.</p>}
    </Card>
  );
}

function Payments({ r }: { r: Awaited<ReturnType<typeof paymentsReport>> }) {
  return (
    <Card>
      <CardHeader title={`Payments and reversals, ${formatDate(r.from)} to ${formatDate(r.to)}`} />
      <Table>
        <THead><tr><Th>Date</Th><Th>Type</Th><Th>Number</Th><Th>Employee</Th><Th>Month</Th><Th>Account</Th><Th align="right">Amount (৳)</Th><Th>By</Th></tr></THead>
        <TBody>
          {r.rows.length === 0 && <EmptyRow colSpan={8}>No payments in this period.</EmptyRow>}
          {r.rows.map((x) => (
            <tr key={`${x.kind}-${x.number}`}>
              <Td>{formatDate(x.date)}</Td>
              <Td>{x.kind === "PAYMENT" ? "Payment" : <span className="text-red-700">Reversal</span>}</Td>
              <Td><Link href={`/salary/payments/${x.paymentId}`} className="font-mono text-xs text-brand-700 hover:underline">{x.number}</Link>{x.kind === "REVERSAL" && <span className="block text-xs text-zinc-500">of {x.paymentNo}</span>}{x.kind === "PAYMENT" && x.reversalNo && <span className="block text-xs text-zinc-500">reversed by {x.reversalNo}</span>}</Td>
              <Td>{x.employee.name}<span className="block font-mono text-xs text-zinc-500">{x.employee.code}</span></Td>
              <Td>{x.monthLabel}</Td><Td>{x.account}</Td>
              <Td align="right">{x.kind === "REVERSAL" ? `−${n(x.amount)}` : n(x.amount)}</Td><Td className="text-xs">{x.by}</Td>
            </tr>
          ))}
          <tr className="font-medium"><Td colSpan={6}>Paid</Td><Td align="right">{n(r.paid)}</Td><Td /></tr>
          <tr className="font-medium"><Td colSpan={6}>Reversed</Td><Td align="right">−{n(r.reversed)}</Td><Td /></tr>
          <tr className="font-semibold"><Td colSpan={6}>Net</Td><Td align="right">{n(r.net)}</Td><Td /></tr>
        </TBody>
      </Table>
    </Card>
  );
}

function History({ r }: { r: Awaited<ReturnType<typeof employeeHistoryReport>> }) {
  return (
    <>
      <Card className="mb-4">
        <CardHeader title={<>{r.employee.name} ({r.employee.code})<span className="block text-xs font-normal text-zinc-500">{[r.employee.designation, r.employee.department, `${monthLabel(`${r.from}-01`)} to ${monthLabel(`${r.to}-01`)}`].filter(Boolean).join(" · ")}</span></>} />
        <Table>
          <THead><tr><Th>Month</Th><Th>Sheet</Th><Th>Status</Th><Th align="right">Gross</Th><Th align="right">Allowances</Th><Th align="right">Deductions</Th><Th align="right">Net</Th><Th align="right">Paid</Th><Th align="right">Unpaid</Th><Th className="print:hidden" /></tr></THead>
          <TBody>
            {r.rows.length === 0 && <EmptyRow colSpan={10}>No posted salary in this period.</EmptyRow>}
            {r.rows.map((x) => (
              <tr key={x.lineId}>
                <Td>{x.monthLabel}</Td><Td><SheetLink id={x.sheetId} no={x.sheetNo} /></Td><Td><SheetStatusBadge status={x.status} /></Td>
                <Td align="right">{n(x.gross)}</Td><Td align="right">{n(x.allowances)}</Td><Td align="right">{n(x.deductions)}</Td><Td align="right" className="font-medium">{n(x.net)}</Td>
                <Td align="right">{n(x.paid)}</Td><Td align="right">{n(x.unpaid)}</Td>
                <Td className="print:hidden">{x.status === "POSTED" && x.net !== "0.00" && <Link href={`/salary/payslips/${x.lineId}`} className="text-xs text-brand-700 hover:underline">Payslip</Link>}</Td>
              </tr>
            ))}
            <tr className="font-semibold"><Td colSpan={3}>Total (posted)</Td><Td align="right">{n(r.totals.gross)}</Td><Td align="right">{n(r.totals.allowances)}</Td><Td align="right">{n(r.totals.deductions)}</Td><Td align="right">{n(r.totals.net)}</Td><Td align="right">{n(r.totals.paid)}</Td><Td align="right">{n(r.totals.unpaid)}</Td><Td className="print:hidden" /></tr>
          </TBody>
        </Table>
      </Card>
      <Card>
        <CardHeader title="Salary structures" />
        <Table>
          <THead><tr><Th>From</Th><Th align="right">Gross (৳)</Th><Th>Recurring components</Th></tr></THead>
          <TBody>
            {r.structures.length === 0 && <EmptyRow colSpan={3}>No structure.</EmptyRow>}
            {r.structures.map((s) => (
              <tr key={s.id}><Td>{formatDate(s.effectiveFrom)}</Td><Td align="right">{n(s.gross)}</Td>
                <Td className="text-xs">{s.components.length ? s.components.map((c) => `${c.name} ${c.type === "ALLOWANCE" ? "+" : "−"}${n(c.amount)}`).join(" · ") : "—"}</Td></tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}

function Components({ r }: { r: Awaited<ReturnType<typeof componentsReport>> }) {
  return (
    <>
      <Card className="mb-4">
        <CardHeader title="By component" />
        <Table>
          <THead><tr><Th>Component</Th><Th>Type</Th><Th align="right">Lines</Th><Th align="right">Total (৳)</Th></tr></THead>
          <TBody>
            {r.summary.length === 0 && <EmptyRow colSpan={4}>No allowances or deductions on posted sheets in this period.</EmptyRow>}
            {r.summary.map((s) => <tr key={`${s.type}-${s.name}`}><Td>{s.name}</Td><Td>{s.type === "ALLOWANCE" ? "Allowance" : "Deduction"}</Td><Td align="right">{s.count}</Td><Td align="right">{n(s.total)}</Td></tr>)}
            <tr className="font-medium"><Td colSpan={3}>Total allowances</Td><Td align="right">{n(r.allowances)}</Td></tr>
            <tr className="font-medium"><Td colSpan={3}>Total deductions</Td><Td align="right">{n(r.deductions)}</Td></tr>
          </TBody>
        </Table>
      </Card>
      <Card>
        <CardHeader title="By employee" />
        <Table>
          <THead><tr><Th>Month</Th><Th>Sheet</Th><Th>Employee</Th><Th>Component</Th><Th>Type</Th><Th align="right">Amount (৳)</Th><Th>Note</Th></tr></THead>
          <TBody>
            {r.rows.length === 0 && <EmptyRow colSpan={7}>None.</EmptyRow>}
            {r.rows.map((x) => (
              <tr key={x.id}>
                <Td>{x.monthLabel}</Td><Td><SheetLink id={x.sheetId} no={x.sheetNo} /></Td>
                <Td>{x.employee.name}<span className="block font-mono text-xs text-zinc-500">{x.employee.code}</span></Td>
                <Td>{x.name}</Td>
                <Td className="text-xs">{x.type === "ALLOWANCE" ? "Allowance" : "Deduction"} · {x.recurring ? "recurring" : "one-time"}</Td>
                <Td align="right">{n(x.amount)}</Td>
                <Td className="text-xs">{x.adjusts && <span className="block">Corrects <SheetLink id={x.adjusts.id} no={x.adjusts.sheetNo} /></span>}{x.note}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}

function Payroll({ r }: { r: Awaited<ReturnType<typeof payroll6100Report>> }) {
  return (
    <>
      <Card className="mb-4">
        <CardHeader title={<>6100 Salaries &amp; Wages by month<span className="block text-xs font-normal text-zinc-500">Payroll = posted salary sheets and their reversals. Non-payroll = every other posting to 6100 (for example the Employee Salaries expense category), shown separately so double recording is visible.</span></>} />
        {!r.matches && <Alert tone="error" className="m-3">The split does not agree with the 6100 ledger. Run the ledger check (db:verify).</Alert>}
        <Table>
          <THead><tr><Th>Month</Th><Th align="right">Payroll (৳)</Th><Th align="right">Non-payroll (৳)</Th><Th>Non-payroll detail</Th><Th align="right">Year-end close (৳)</Th><Th align="right">Total (৳)</Th><Th align="right">6100 ledger (৳)</Th></tr></THead>
          <TBody>
            {r.months.map((m) => (
              <tr key={m.month} className={cn(!m.matches && "bg-red-50")}>
                <Td>{m.monthLabel}</Td><Td align="right">{n(m.payroll)}</Td><Td align="right">{n(m.nonPayrollTotal)}</Td>
                <Td className="text-xs">{m.nonPayroll.map((x) => `${x.label} ${n(x.amount)}`).join(" · ") || "—"}</Td>
                <Td align="right">{n(m.yearEnd)}</Td><Td align="right" className="font-medium">{n(m.total)}</Td><Td align="right">{n(m.ledger)}</Td>
              </tr>
            ))}
            <tr className="font-semibold"><Td>Total</Td><Td align="right">{n(r.totals.payroll)}</Td><Td align="right">{n(r.totals.nonPayroll)}</Td><Td /><Td align="right">{n(r.totals.yearEnd)}</Td><Td align="right">{n(r.totals.total)}</Td><Td align="right">{n(r.totals.ledger)}</Td></tr>
          </TBody>
        </Table>
      </Card>
      <Card>
        <CardHeader title="Non-payroll postings to 6100" />
        <Table>
          <THead><tr><Th>Date</Th><Th>Entry</Th><Th>Source</Th><Th>Narration</Th><Th align="right">Amount (৳)</Th></tr></THead>
          <TBody>
            {r.documents.length === 0 && <EmptyRow colSpan={5}>None in this period.</EmptyRow>}
            {r.documents.map((x) => <tr key={x.id}><Td>{formatDate(x.date)}</Td><Td className="font-mono text-xs">{x.entryNo}</Td><Td>{x.label}</Td><Td className="max-w-md">{x.narration}</Td><Td align="right">{n(x.amount)}</Td></tr>)}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
