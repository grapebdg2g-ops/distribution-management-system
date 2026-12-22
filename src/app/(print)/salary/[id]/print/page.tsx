import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { getSheet } from "@/server/modules/salary/sheets";
import { getCompany } from "@/server/modules/settings/service";
import { AppError } from "@/server/errors";
import { AccessDenied } from "@/components/ui/page";
import { D, dec, formatBDT, moneyStr } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { PrintControls } from "../../../print-controls";

export const metadata = { title: "Salary sheet" };

const n = (v: string) => formatBDT(v, { symbol: false });

/** The monthly salary sheet's print layout (Phase 5 Step 6e; parent §9.1): salary:VIEW + salary:PRINT. A4 landscape. */
export default async function SalarySheetPrintPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("salary");
  if (!allowed || !can(auth, "salary", "PRINT")) return <AccessDenied />;
  const { id } = await params;
  const s = await getSheet(id).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const company = await getCompany();
  const sum = (k: "gross" | "allowances" | "deductions") => moneyStr(s.lines.reduce((a, l) => a.plus(dec(l[k])), new D(0)));
  return (
    <div className="mx-auto max-w-6xl p-6 text-xs text-black print:p-0">
      <style>{"@page { size: A4 landscape; margin: 12mm; } @media print { body { background: #fff; } }"}</style>
      <PrintControls />
      <div data-testid="salary-sheet-print">
        <header className="mb-3 flex items-end justify-between border-b border-zinc-400 pb-2">
          <div><div className="text-base font-bold">{company.name}</div>{company.address && <div>{company.address}</div>}</div>
          <div className="text-right">
            <div className="text-sm font-semibold">Salary sheet {s.sheetNo} — {s.monthLabel}</div>
            <div>Status: {s.status.toLowerCase()}{s.journalEntry ? ` · Journal ${s.journalEntry.entryNo}` : ""}</div>
          </div>
        </header>
        {s.status === "REVERSED" && <div className="mb-2 text-center text-sm font-bold">*** REVERSED{s.reversal ? ` by ${s.reversal.reversalNo} on ${formatDate(s.reversal.date)}` : ""} ***</div>}
        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b border-zinc-500 text-left">
              <th className="py-1">Code</th><th className="py-1">Employee</th><th className="py-1">Allowances and deductions</th>
              <th className="py-1 text-right">Gross</th><th className="py-1 text-right">Allowances</th><th className="py-1 text-right">Deductions</th><th className="py-1 text-right">Net</th>
              {(s.status === "POSTED" || s.status === "REVERSED") && <><th className="py-1 text-right">Paid</th><th className="py-1 text-right">Unpaid</th></>}
            </tr>
          </thead>
          <tbody>
            {s.lines.map((l) => (
              <tr key={l.id} className="border-b border-zinc-200 align-top">
                <td className="py-1 font-mono">{l.code}</td><td className="py-1">{l.name}{l.note && <span className="block text-zinc-600">{l.note}</span>}</td>
                <td className="py-1">{l.components.map((c) => `${c.name} ${c.type === "ALLOWANCE" ? "+" : "−"}${n(c.amount)}`).join(" · ") || "—"}</td>
                <td className="py-1 text-right">{n(l.gross)}</td><td className="py-1 text-right">{n(l.allowances)}</td><td className="py-1 text-right">{n(l.deductions)}</td>
                <td className="py-1 text-right font-semibold">{n(l.net)}</td>
                {(s.status === "POSTED" || s.status === "REVERSED") && <><td className="py-1 text-right">{n(l.paid)}</td><td className="py-1 text-right">{s.status === "REVERSED" ? "—" : n(l.unpaid)}</td></>}
              </tr>
            ))}
            <tr className="border-t-2 border-zinc-600 font-bold">
              <td className="py-1" colSpan={3}>Total ({s.lines.length} employees)</td>
              <td className="py-1 text-right">{n(sum("gross"))}</td><td className="py-1 text-right">{n(sum("allowances"))}</td><td className="py-1 text-right">{n(sum("deductions"))}</td>
              <td className="py-1 text-right">{n(s.total)}</td>
              {(s.status === "POSTED" || s.status === "REVERSED") && <><td className="py-1 text-right">{n(s.totalPaid)}</td><td className="py-1 text-right">{s.status === "REVERSED" ? "—" : n(s.totalUnpaid)}</td></>}
            </tr>
          </tbody>
        </table>
        {s.notIncluded && (s.notIncluded.noStructure.length > 0 || s.notIncluded.checkDates.length > 0) && (
          <section className="mt-3">
            <div className="font-semibold">Not included</div>
            {s.notIncluded.noStructure.length > 0 && <div>No salary structure: {s.notIncluded.noStructure.map((e) => `${e.name} (${e.code})`).join(", ")}</div>}
            {s.notIncluded.checkDates.length > 0 && <div>Check join / exit dates: {s.notIncluded.checkDates.map((e) => `${e.name} (${e.code})`).join(", ")}</div>}
          </section>
        )}
        <section className="mt-4 grid grid-cols-2 gap-x-8 gap-y-1">
          <div>Created by: {s.createdBy ?? "—"}</div>
          <div>Calculated by: {s.calculatedBy ?? "—"} · {formatDateTime(s.calculatedAt)}</div>
          <div>Edited by: {s.editors.map((e) => e.name).filter(Boolean).join(", ") || "—"}</div>
          <div>Submitted by: {s.submittedBy ?? "—"}</div>
          <div>Approved by: {s.approvedBy ?? "—"}{s.approvedAt ? ` · ${formatDateTime(s.approvedAt)}` : ""}</div>
        </section>
        <div className="mt-14 grid grid-cols-3 gap-16 text-center">
          <div className="border-t border-zinc-500 pt-1">Prepared by</div>
          <div className="border-t border-zinc-500 pt-1">Checked by</div>
          <div className="border-t border-zinc-500 pt-1">Approved by</div>
        </div>
      </div>
    </div>
  );
}
