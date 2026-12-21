import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { employeeOfUser } from "@/server/modules/salary/shared";
import { listPayments, paymentAccounts, unpaidLines } from "@/server/modules/salary/payments";
import { listQuery } from "@/server/http/handler";
import { prisma } from "@/server/db";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { FilterSelect } from "@/components/ui/filters";
import { cn } from "@/lib/cn";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { PayLineDialog } from "../payment-actions";
import { PaymentStatusBadge, SalaryTabs } from "../tabs";

export const metadata = { title: "Salary payments" };

/**
 * Phase 5 Step 6d (docs/PHASE5_STEP6D_PLAN.md §5.1; OD-10): the payment register and the on-screen Unpaid list
 * (salary:VIEW; paying needs salary:POST). The formal "Salary payable (unpaid)" report and its CSV are Step 6e.
 */
export default async function SalaryPaymentsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("salary");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const view = params.view === "unpaid" ? "unpaid" : "register";
  const q = listQuery.parse(params);
  const month = params.month && /^\d{4}-\d{2}$/.test(params.month) ? params.month : undefined;
  const mayPay = can(auth, "salary", "POST");
  const [register, unpaid, accounts, own, months, moneyAccounts] = await Promise.all([
    view === "register" ? listPayments({ ...q, month, accountId: params.accountId, status: params.status }) : Promise.resolve(null),
    view === "unpaid" ? unpaidLines({ month }) : Promise.resolve(null),
    mayPay && view === "unpaid" ? paymentAccounts() : Promise.resolve([]),
    employeeOfUser(prisma, auth.user.id),
    prisma.salarySheet.findMany({ where: { status: { in: ["POSTED", "REVERSED"] } }, select: { month: true }, distinct: ["month"], orderBy: { month: "desc" }, take: 36 }),
    view === "register" ? paymentAccounts() : Promise.resolve([]),
  ]);
  const monthOpts = months.map((m) => { const v = m.month.toISOString().slice(0, 7); return { value: v, label: v }; });
  const tab = (key: string, label: string) => (
    <Link href={key === "unpaid" ? "/salary/payments?view=unpaid" : "/salary/payments"} className={cn("rounded-lg px-3 py-1.5 text-sm font-medium", view === key ? "bg-brand-600 text-white" : "text-zinc-600 hover:bg-zinc-100")}>{label}</Link>
  );
  return (
    <>
      <PageHeader title="Salary payments" description="Payments against posted salary sheets: Dr Salaries Payable (Payroll), Cr the cash or bank account, never more than a line's unpaid salary and never by the paid employee. A payment is corrected only by a payment reversal." />
      <SalaryTabs active="payments" />
      <div className="mb-3 flex gap-2 print:hidden">{tab("register", "Register")}{tab("unpaid", "Unpaid")}</div>
      {register && (
        <Card>
          <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
            <FilterSelect name="month" label="Month" options={monthOpts} />
            <FilterSelect name="accountId" label="Account" options={moneyAccounts.map((a) => ({ value: a.id, label: a.name }))} />
            <FilterSelect name="status" label="Status" options={[{ value: "PAID", label: "Paid" }, { value: "PENDING", label: "Reversal pending" }, { value: "REVERSED", label: "Reversed" }]} />
          </div>
          <Table>
            <THead><tr><Th>Payment</Th><Th>Date</Th><Th>Month</Th><Th>Employee</Th><Th>Account</Th><Th align="right">Amount</Th><Th>Recorded by</Th><Th>Status</Th></tr></THead>
            <TBody>
              {register.rows.length === 0 && <EmptyRow colSpan={8}>No salary payments match.</EmptyRow>}
              {register.rows.map((r) => (
                <tr key={r.id}>
                  <Td><Link href={`/salary/payments/${r.id}`} className="font-mono text-xs text-brand-700 hover:underline">{r.paymentNo}</Link></Td>
                  <Td className="text-xs">{formatDate(r.date)}</Td>
                  <Td className="text-xs"><Link href={`/salary/${r.sheet.id}`} className="text-brand-700 hover:underline">{r.sheet.monthLabel}</Link></Td>
                  <Td className="text-sm">{r.employee.name} <span className="text-xs text-zinc-500">({r.employee.code})</span></Td>
                  <Td className="text-xs">{r.moneyAccount.name}</Td>
                  <Td align="right" className="font-medium">{formatBDT(r.amount)}</Td>
                  <Td className="text-xs">{r.createdBy}</Td>
                  <Td><PaymentStatusBadge status={r.status} /></Td>
                </tr>
              ))}
            </TBody>
          </Table>
          <Pagination page={q.page} pageSize={q.pageSize} total={register.total} pageCount={Math.max(1, Math.ceil(register.total / q.pageSize))} params={params} basePath="/salary/payments" />
        </Card>
      )}
      {unpaid && (
        <Card>
          <CardHeader title={`Unpaid salary — ${formatBDT(unpaid.total)}`} />
          <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
            <FilterSelect name="month" label="Month" options={monthOpts} />
          </div>
          <Table>
            <THead><tr><Th>Month</Th><Th>Sheet</Th><Th>Employee</Th><Th align="right">Net</Th><Th align="right">Paid</Th><Th align="right">Unpaid</Th>{mayPay && <Th />}</tr></THead>
            <TBody>
              {unpaid.rows.length === 0 && <EmptyRow colSpan={7}>Nothing unpaid.</EmptyRow>}
              {unpaid.rows.map((r) => (
                <tr key={r.lineId}>
                  <Td className="text-xs">{r.monthLabel}</Td>
                  <Td><Link href={`/salary/${r.sheetId}`} className="font-mono text-xs text-brand-700 hover:underline">{r.sheetNo}</Link></Td>
                  <Td className="text-sm">{r.name} <span className="text-xs text-zinc-500">({r.code})</span></Td>
                  <Td align="right">{formatBDT(r.net)}</Td>
                  <Td align="right">{formatBDT(r.paid)}</Td>
                  <Td align="right" className="font-medium">{formatBDT(r.unpaid)}</Td>
                  {mayPay && <Td align="right">{own === r.employeeId ? <span className="text-xs text-zinc-400">Another user pays your salary</span>
                    : <PayLineDialog accounts={accounts.map((a) => ({ id: a.id, name: a.name }))} line={{ id: r.lineId, code: r.code, name: r.name, unpaid: r.unpaid, periodEnd: r.periodEnd, sheetNo: r.sheetNo, monthLabel: r.monthLabel }} />}</Td>}
                </tr>
              ))}
            </TBody>
          </Table>
          <p className="border-t border-zinc-100 p-3 text-xs text-zinc-500">Lines of posted sheets with salary still to pay (net less payments, plus reversed payments). The formal salary payable report and its export come with the salary reports.</p>
        </Card>
      )}
    </>
  );
}
