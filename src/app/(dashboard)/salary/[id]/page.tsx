import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { canDecide } from "@/server/modules/approvals/service";
import { adjustableSheets, getSheet } from "@/server/modules/salary/sheets";
import { paymentAccounts } from "@/server/modules/salary/payments";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { formatBDT } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { LineEditDialog, RecalculateDialog, ReverseSheetDialog, SheetDecision, SubmitSheetButton } from "../salary-actions";
import { PayLineDialog, PaySheetDialog } from "../payment-actions";
import { SalaryTabs, SheetStatusBadge } from "../tabs";

export const metadata = { title: "Salary sheet" };

const TYPE_LABEL: Record<string, string> = { SALARY_SHEET: "Approval", SALARY_SHEET_REVERSAL: "Reversal" };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><dt className="text-xs uppercase text-zinc-500">{label}</dt><dd className="mt-0.5 text-sm text-zinc-900">{children}</dd></div>;
}

/** A salary sheet (salary:VIEW): lines, makers, request history, and the actions this user may take now. */
export default async function SalarySheetPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("salary");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const s = await getSheet(id, auth).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const mayCreate = can(auth, "salary", "CREATE");
  const draft = s.status === "DRAFT";
  const adjustable = draft && mayCreate ? await adjustableSheets(s.month) : [];
  const pendingApproval = s.status === "SUBMITTED" ? s.requests.find((r) => r.id === s.approvalId && r.status === "PENDING") ?? null : null;
  const ownRequest = pendingApproval?.requestedById === auth.user.id;
  const mayDecide = !!pendingApproval && !ownRequest && canDecide(auth, "SALARY_SHEET");
  const hardBlock = s.blockers.find((b) => b.code === "MAKER" || b.code === "OWN_LINE") ?? null;
  const monthOpen = s.blockers.find((b) => b.code !== "MAKER" && b.code !== "OWN_LINE") ?? null; // month open, or stale / incomplete (OD-3)
  const onSheet = s.lines.some((l) => l.own);
  // OD-1: an own-line user may ask for a reversal above the threshold, never reverse directly (the service agrees).
  const mayReverse = s.status === "POSTED" && can(auth, "salary", "APPROVE") && !s.pendingReversalId && s.paymentsEver === 0
    && (s.reversalNeedsApproval || (s.approvedById !== auth.user.id && !onSheet));
  // Step 6d: payments on a posted sheet (salary:POST); never on the user's own line (S10b, the service agrees).
  const mayPay = s.status === "POSTED" && can(auth, "salary", "POST");
  const accounts = mayPay ? (await paymentAccounts()).map((a) => ({ id: a.id, name: a.name })) : [];
  const payable = (l: (typeof s.lines)[number]) => mayPay && !l.own && Number(l.unpaid) > 0;
  const showPaid = s.status === "POSTED" || s.status === "REVERSED";
  const makers = [
    { role: "Created", name: s.createdBy },
    { role: "Last calculated", name: s.calculatedBy },
    ...(s.submittedBy ? [{ role: "Submitted", name: s.submittedBy }] : []),
  ];
  return (
    <>
      <PageHeader title={`Salary sheet ${s.sheetNo}`} description={<>{s.monthLabel} · <SheetStatusBadge status={s.status} /></>}
        actions={<div className="flex flex-wrap gap-2 print:hidden">
          <Link href="/salary" className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">All sheets</Link>
          {can(auth, "salary", "PRINT") && <Link href={`/salary/${s.id}/print`} className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">Print sheet</Link>}
          {draft && mayCreate && <RecalculateDialog sheetId={s.id} />}
          {draft && mayCreate && <SubmitSheetButton sheetId={s.id} total={s.total} monthLabel={s.monthLabel} />}
          {mayPay && Number(s.totalUnpaid) > 0 && <PaySheetDialog sheetId={s.id} sheetNo={s.sheetNo} periodEnd={s.periodEnd} accounts={accounts} />}
          {mayReverse && <ReverseSheetDialog sheetId={s.id} sheetNo={s.sheetNo} total={s.total} threshold={s.threshold} needsApproval={s.reversalNeedsApproval} />}
        </div>} />
      <SalaryTabs active="sheets" />

      {draft && s.stale && (
        <Alert tone="warning" className="mb-4">
          The salary structures or employee dates changed since this sheet was calculated
          {s.stale.added.length > 0 && <> — to add: {s.stale.added.map((x) => x.code).join(", ")}</>}
          {s.stale.changed.length > 0 && <> — to update: {s.stale.changed.map((x) => x.code).join(", ")}</>}
          {s.stale.removed.length > 0 && <> — to remove: {s.stale.removed.map((x) => x.code).join(", ")}</>}
          . Recalculate it before submitting.
        </Alert>
      )}
      {s.status === "SUBMITTED" && (
        <Card className="mb-4">
          <CardBody className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm text-zinc-700">
              <p className="font-medium text-zinc-900">Waiting for approval</p>
              {ownRequest ? <p>You submitted this sheet; another user must decide it.</p>
                : hardBlock ? <p>{hardBlock.message}.</p>
                : monthOpen ? <p>{monthOpen.message}</p>
                : !canDecide(auth, "SALARY_SHEET") ? <p>Needs salary and approval rights.</p>
                : <p>Approving posts the sheet at once, dated {formatDate(s.periodEnd)}.</p>}
            </div>
            {mayDecide && pendingApproval && <SheetDecision approvalId={pendingApproval.id} approveHidden={!!hardBlock} approveDisabledReason={monthOpen?.message ?? null} />}
          </CardBody>
        </Card>
      )}
      {s.status === "POSTED" && s.pendingReversalId && <Alert tone="info" className="mb-4">A reversal of this sheet is waiting for approval (Salary → Approvals).</Alert>}
      {s.status === "POSTED" && onSheet && can(auth, "salary", "APPROVE") && <Alert tone="info" className="mb-4">{s.reversalNeedsApproval ? "This sheet contains your own salary. You may ask for its reversal, but another user must approve it." : "This sheet contains your own salary, so another user must reverse it."}</Alert>}
      {s.status === "REVERSED" && s.reversal && <Alert tone="info" className="mb-4">Reversed by {s.reversal.reversalNo} on {formatDate(s.reversal.date)} ({s.reversal.by}): {s.reversal.reason}. A new sheet can be generated for {s.monthLabel}.</Alert>}

      <Card className="mb-4">
        <CardBody>
          <dl className="grid gap-4 sm:grid-cols-4">
            <Row label="Month">{s.monthLabel}</Row>
            <Row label="Total net"><span className="text-lg font-semibold">{formatBDT(s.total)}</span></Row>
            <Row label="Can be approved from">{formatDate(s.approvableFrom)}</Row>
            <Row label="Journal">{s.journalEntry ? <span className="font-mono text-xs">{s.journalEntry.entryNo}</span> : "—"}</Row>
            <Row label="Calculated">{formatDateTime(s.calculatedAt)}</Row>
            <Row label="Approved by">{s.approvedBy ?? "—"}{s.approvedAt && <><br /><span className="text-xs text-zinc-500">{formatDateTime(s.approvedAt)}</span></>}</Row>
            <Row label="Employees">{s.lines.length}</Row>
            <Row label="Reversal threshold">{formatBDT(s.threshold)}</Row>
            {showPaid && <Row label="Paid">{formatBDT(s.totalPaid)}</Row>}
            {s.status === "POSTED" && <Row label="Unpaid"><span className="font-semibold">{formatBDT(s.totalUnpaid)}</span></Row>}
          </dl>
        </CardBody>
      </Card>

      <Card className="mb-4">
        <CardHeader title="Lines" />
        <Table>
          <THead><tr><Th>Employee</Th><Th align="right">Gross</Th><Th>Components</Th><Th align="right">Allowances</Th><Th align="right">Deductions</Th><Th align="right">Net</Th>{showPaid && <><Th align="right">Paid</Th><Th align="right">Unpaid</Th></>}{((draft && mayCreate) || mayPay) && <Th />}</tr></THead>
          <TBody>
            {s.lines.length === 0 && <EmptyRow colSpan={10}>No lines.</EmptyRow>}
            {s.lines.map((l) => (
              <tr key={l.id}>
                <Td className="text-sm">{l.name} <span className="text-xs text-zinc-500">({l.code})</span>{l.own && <Badge tone="brand" className="ml-2">your salary</Badge>}{l.note && <div className="text-xs text-zinc-500">{l.note}</div>}{s.status === "POSTED" && Number(l.net) > 0 && <Link href={`/salary/payslips/${l.id}`} className="block text-xs text-brand-700 hover:underline print:hidden">Payslip</Link>}</Td>
                <Td align="right">{formatBDT(l.gross)}</Td>
                <Td className="max-w-sm text-xs text-zinc-600">
                  {l.components.length === 0 ? "—" : l.components.map((c) => (
                    <div key={c.id}>{c.type === "DEDUCTION" ? "−" : "+"} {c.name} {formatBDT(c.amount)}{!c.recurring && <Badge tone="blue" className="ml-1">one-time</Badge>}{c.adjustsSheetId && <Badge tone="amber" className="ml-1">adjustment</Badge>}</div>
                  ))}
                </Td>
                <Td align="right">{formatBDT(l.allowances)}</Td>
                <Td align="right">{formatBDT(l.deductions)}</Td>
                <Td align="right" className="font-medium">{formatBDT(l.net)}</Td>
                {showPaid && <><Td align="right">{formatBDT(l.paid)}{Number(l.reversed) > 0 && <div className="text-xs text-zinc-500">{formatBDT(l.reversed)} reversed</div>}</Td><Td align="right">{s.status === "POSTED" ? formatBDT(l.unpaid) : "—"}</Td></>}
                {draft && mayCreate && <Td align="right"><LineEditDialog sheetId={s.id} calculatedAt={s.calculatedAt} adjustable={adjustable} line={l} /></Td>}
                {mayPay && <Td align="right">{payable(l) ? <PayLineDialog accounts={accounts} line={{ id: l.id, code: l.code, name: l.name, unpaid: l.unpaid, periodEnd: s.periodEnd, sheetNo: s.sheetNo, monthLabel: s.monthLabel }} /> : l.own && Number(l.unpaid) > 0 ? <span className="text-xs text-zinc-400">Another user pays your salary</span> : null}</Td>}
              </tr>
            ))}
            {s.lines.length > 0 && <tr className="bg-zinc-50 font-semibold"><Td colSpan={5}>Total</Td><Td align="right">{formatBDT(s.total)}</Td>{showPaid && <><Td align="right">{formatBDT(s.totalPaid)}</Td><Td align="right">{s.status === "POSTED" ? formatBDT(s.totalUnpaid) : "—"}</Td></>}{((draft && mayCreate) || mayPay) && <Td />}</tr>}
          </TBody>
        </Table>
      </Card>

      {draft && s.notIncluded && (s.notIncluded.noStructure.length > 0 || s.notIncluded.checkDates.length > 0) && (
        <div className="mb-4 grid gap-4 sm:grid-cols-2">
          <Card>
            <CardHeader title="Not included — no salary structure" />
            <CardBody>
              {s.notIncluded.noStructure.length === 0 ? <p className="text-sm text-zinc-500">None.</p>
                : <ul className="space-y-1 text-sm">{s.notIncluded.noStructure.map((e) => <li key={e.employeeId}><Link href={`/salary/structures?employeeId=${e.employeeId}`} className="text-brand-700 hover:underline">{e.name} ({e.code})</Link></li>)}</ul>}
              <p className="mt-2 text-xs text-zinc-500">They worked in the month but have no salary structure in force. Add one, then recalculate.</p>
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Not included — check join / exit date" />
            <CardBody>
              {s.notIncluded.checkDates.length === 0 ? <p className="text-sm text-zinc-500">None.</p>
                : <ul className="space-y-1 text-sm">{s.notIncluded.checkDates.map((e) => <li key={e.employeeId}><Link href={`/staff/${e.employeeId}`} className="text-brand-700 hover:underline">{e.name} ({e.code})</Link></li>)}</ul>}
              <p className="mt-2 text-xs text-zinc-500">Active employees left out only because the join date is missing or the exit date is before this month. For information only.</p>
            </CardBody>
          </Card>
        </div>
      )}

      {showPaid && (
        <Card className="mb-4">
          <CardHeader title="Payments" />
          <Table>
            <THead><tr><Th>Payment</Th><Th>Date</Th><Th>Employee</Th><Th>Account</Th><Th align="right">Amount</Th><Th>Reversal</Th></tr></THead>
            <TBody>
              {s.payments.length === 0 && <EmptyRow colSpan={6}>No payments yet.</EmptyRow>}
              {s.payments.map((p) => (
                <tr key={p.id}>
                  <Td><Link href={`/salary/payments/${p.id}`} className="font-mono text-xs text-brand-700 hover:underline">{p.paymentNo}</Link></Td>
                  <Td className="text-xs">{formatDate(p.date)}</Td>
                  <Td className="text-sm">{p.name} <span className="text-xs text-zinc-500">({p.code})</span></Td>
                  <Td className="text-xs">{p.account}</Td>
                  <Td align="right">{formatBDT(p.amount)}</Td>
                  <Td className="text-xs">{p.reversalNo ?? "—"}</Td>
                </tr>
              ))}
            </TBody>
          </Table>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Makers" />
          <CardBody>
            <ul className="space-y-1 text-sm text-zinc-700">
              {makers.map((m) => <li key={m.role}><span className="text-zinc-500">{m.role}:</span> {m.name}</li>)}
              {s.editors.map((e, i) => <li key={i}><span className="text-zinc-500">Worked on the draft:</span> {e.name} <span className="text-xs text-zinc-500">({formatDateTime(e.firstEditAt)} – {formatDateTime(e.lastEditAt)})</span></li>)}
            </ul>
            <p className="mt-2 text-xs text-zinc-500">None of them may approve this sheet, and nor may anyone whose own salary is on it.</p>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Requests" />
          <Table>
            <THead><tr><Th>Requested</Th><Th>Type</Th><Th>Status</Th><Th>Decision</Th></tr></THead>
            <TBody>
              {s.requests.length === 0 && <EmptyRow colSpan={4}>No requests yet.</EmptyRow>}
              {s.requests.map((r) => (
                <tr key={r.id}>
                  <Td className="text-xs">{r.requestedBy}<br />{formatDateTime(r.createdAt)}</Td>
                  <Td className="text-xs">{TYPE_LABEL[r.type] ?? r.type}</Td>
                  <Td><Badge tone={r.status === "APPROVED" ? "green" : r.status === "PENDING" ? "amber" : r.status === "REJECTED" ? "red" : "gray"}>{r.status.toLowerCase()}</Badge></Td>
                  <Td className="text-xs">{r.decidedBy ? <>{r.decidedBy} · {formatDateTime(r.decidedAt)}</> : "—"}{r.decisionNote && <div className="text-zinc-500">{r.decisionNote}</div>}</Td>
                </tr>
              ))}
            </TBody>
          </Table>
        </Card>
      </div>
    </>
  );
}
