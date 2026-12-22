import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { getPayslip } from "@/server/modules/salary/reports";
import { getCompany } from "@/server/modules/settings/service";
import { AppError } from "@/server/errors";
import { AccessDenied } from "@/components/ui/page";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { PrintControls } from "../../../print-controls";

export const metadata = { title: "Payslip" };

const n = (v: string) => formatBDT(v, { symbol: false });

/** Payslip (Phase 5 Step 6e; S14: salary:VIEW, browser print or PDF; OD-12: posted sheets with pay only). A4, print CSS only. */
export default async function PayslipPage({ params }: { params: Promise<{ lineId: string }> }) {
  const { allowed } = await pageAccess("salary");
  if (!allowed) return <AccessDenied />;
  const { lineId } = await params;
  const p = await getPayslip(lineId).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const company = await getCompany();
  const allowances = p.components.filter((c) => c.type === "ALLOWANCE");
  const deductions = p.components.filter((c) => c.type === "DEDUCTION");
  return (
    <div className="mx-auto max-w-3xl p-6 text-sm text-black print:p-0">
      <style>{"@page { size: A4; margin: 15mm; } @media print { body { background: #fff; } }"}</style>
      <PrintControls><a href={`/api/v1/salary/payslips/${p.lineId}?format=pdf`} className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-50">Download PDF</a></PrintControls>
      <div data-testid="payslip">
        <header className="mb-4 border-b border-zinc-300 pb-3 text-center">
          <div className="text-lg font-bold">{company.name}</div>
          {company.address && <div className="text-xs">{company.address}</div>}
          <div className="mt-2 text-base font-semibold">Payslip — {p.sheet.monthLabel}</div>
        </header>
        <dl className="mb-4 grid grid-cols-2 gap-x-6 gap-y-1">
          <Item l="Employee" r={`${p.employee.name} (${p.employee.code})`} />
          <Item l="Salary sheet" r={p.sheet.sheetNo} />
          <Item l="Designation" r={p.employee.designation ?? "—"} />
          <Item l="Period" r={`${formatDate(p.sheet.month)} to ${formatDate(p.sheet.periodEnd)}`} />
          <Item l="Department" r={p.employee.department ?? "—"} />
        </dl>
        <table className="mb-4 w-full border-collapse">
          <thead><tr className="border-b border-zinc-400 text-left"><th className="py-1">Earnings and deductions</th><th className="py-1 text-right">Amount (৳)</th></tr></thead>
          <tbody>
            <Line l="Gross salary" r={n(p.gross)} />
            {allowances.map((c) => <Line key={c.id} l={`${c.name}${c.recurring ? "" : " (one-time)"}${c.adjusts ? ` — corrects ${c.adjusts}` : ""}`} r={n(c.amount)} sub />)}
            <Line l="Total allowances" r={n(p.allowances)} />
            {deductions.map((c) => <Line key={c.id} l={`${c.name}${c.recurring ? "" : " (one-time)"}${c.adjusts ? ` — corrects ${c.adjusts}` : ""}`} r={`−${n(c.amount)}`} sub />)}
            <Line l="Total deductions" r={`−${n(p.deductions)}`} />
            <tr className="border-t-2 border-zinc-600 font-bold"><td className="py-1.5">Net salary</td><td className="py-1.5 text-right">{n(p.net)}</td></tr>
          </tbody>
        </table>
        <table className="mb-4 w-full border-collapse">
          <thead><tr className="border-b border-zinc-400 text-left"><th className="py-1">Payment</th><th className="py-1">Date</th><th className="py-1">Account</th><th className="py-1 text-right">Amount (৳)</th></tr></thead>
          <tbody>
            {p.payments.length === 0 && <tr><td colSpan={4} className="py-1 text-zinc-600">No payment yet.</td></tr>}
            {p.payments.map((x) => (
              <tr key={x.id} className="border-b border-zinc-200">
                <td className="py-1">{x.paymentNo}{x.reference ? ` · ${x.reference}` : ""}{x.reversal && <span className="block text-xs">Reversed by {x.reversal.reversalNo} on {formatDate(x.reversal.date)}</span>}</td>
                <td className="py-1">{formatDate(x.date)}</td><td className="py-1">{x.account}</td>
                <td className={`py-1 text-right ${x.reversal ? "line-through" : ""}`}>{n(x.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="ml-auto w-72">
          <Item l="Paid" r={n(p.paid)} />
          <Item l="Unpaid" r={n(p.unpaid)} />
        </dl>
        <p className="mt-2 text-right text-xs text-zinc-600">Paid and unpaid as at {formatDate(p.asOf)}.</p>
        <div className="mt-16 grid grid-cols-2 gap-16 text-center text-xs">
          <div className="border-t border-zinc-500 pt-1">Employee signature</div>
          <div className="border-t border-zinc-500 pt-1">Authorised signature</div>
        </div>
      </div>
    </div>
  );
}

const Item = ({ l, r }: { l: string; r: string }) => <div className="flex justify-between gap-3"><dt className="text-zinc-600">{l}</dt><dd className="font-medium">{r}</dd></div>;
const Line = ({ l, r, sub }: { l: string; r: string; sub?: boolean }) => <tr className="border-b border-zinc-200"><td className={`py-1 ${sub ? "pl-4 text-zinc-700" : ""}`}>{l}</td><td className="py-1 text-right">{r}</td></tr>;
