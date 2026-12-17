import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { commissionRights, getStatement } from "@/server/modules/sr/commission";
import { scopeOf } from "@/server/modules/sr/scope";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { formatBDT } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { PrintButton } from "@/app/(dashboard)/purchases/purchase-actions";
import { StatementActions } from "../commission-actions";
import { StatementStatusBadge } from "../status-badge";

export const metadata = { title: "Commission statement" };

const KIND = { ALLOCATION: "Collection allocated", ALLOCATION_REVERSAL: "Collection reversed", RETURN: "Sales return" } as const;

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><dt className="text-xs uppercase text-zinc-500">{label}</dt><dd className="mt-0.5 text-sm text-zinc-900">{children}</dd></div>;
}

export default async function StatementPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("sr", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const scope = scopeOf(auth);
  const st = await getStatement(id, scope).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const rights = commissionRights(auth, scope);
  const month = st.month.toISOString().slice(0, 7);
  const monthName = st.month.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  return (
    <>
      <PageHeader title={`Commission statement ${st.statementNo}`} description={<StatementStatusBadge status={st.status} />}
        actions={<div className="flex flex-wrap gap-2 print:hidden">
          <Link href="/sr/commission" className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">All statements</Link>
          <PrintButton />
          {rights.post && st.status === "DRAFT" && <StatementActions id={st.id} repId={st.repId} month={month} amount={st.amount.toString()} />}
        </div>} />
      {st.status === "SUBMITTED" && <Alert tone="info" className="mb-4 print:hidden">Waiting for approval (SR &amp; DSR → Approvals). Another user with SR and accounting approval rights approves it; the submitter cannot.</Alert>}
      <Card className="mb-4">
        <CardBody>
          <dl className="grid gap-4 sm:grid-cols-4">
            <Row label="SR / DSR">{scope ? st.rep.employee.name : <Link href={`/sr/${st.rep.id}`} className="text-brand-700 hover:underline">{st.rep.employee.name}</Link>} ({st.rep.code}, {st.rep.type})</Row>
            <Row label="Month">{monthName}</Row>
            <Row label="Base (net collected sales)">{formatBDT(st.base.toString())}</Row>
            <Row label="Commission"><span className="text-lg font-semibold">{formatBDT(st.amount.toString())}</span></Row>
            <Row label="Calculated by">{st.calculatedByName}<br /><span className="text-xs text-zinc-500">{formatDateTime(st.calculatedAt)}</span></Row>
            <Row label="Submitted by">{st.submittedByName ?? "—"}{st.submittedAt && <><br /><span className="text-xs text-zinc-500">{formatDateTime(st.submittedAt)}</span></>}</Row>
            <Row label="Approved by">{st.status === "POSTED" ? st.decidedByName : "—"}{st.status === "POSTED" && st.decidedAt && <><br /><span className="text-xs text-zinc-500">{formatDateTime(st.decidedAt)}</span></>}</Row>
            <Row label="Journal">{st.journalEntry ? <span className="font-mono text-xs">{st.journalEntry.entryNo} · {formatDate(st.journalEntry.date)}</span> : st.status === "POSTED" ? "None (zero statement)" : "—"}</Row>
          </dl>
        </CardBody>
      </Card>
      <Card className="mb-4">
        <div className="border-b border-zinc-100 px-4 py-3 text-sm font-semibold text-zinc-800">Lines</div>
        <Table>
          <THead><tr><Th>Date</Th><Th>Invoice</Th><Th>Customer</Th><Th align="right">Base</Th><Th align="right">Rate</Th><Th align="right">Commission</Th></tr></THead>
          <TBody>
            {st.lines.length === 0 && <EmptyRow colSpan={6}>Nothing collected or taken back for this SR / DSR in the period.</EmptyRow>}
            {st.lines.map((l) => (
              <tr key={l.id}>
                <Td className="text-xs">{formatDate(l.date)}{l.priorPeriod && <Badge tone="blue" className="ml-2">prior period</Badge>}</Td>
                <Td className="font-mono text-xs">{l.sale.invoiceNo}</Td>
                <Td className="text-xs">{l.sale.customer.name}</Td>
                <Td align="right" className={l.base.lt(0) ? "text-red-700" : ""}>{formatBDT(l.base.toString())}</Td>
                <Td align="right">{l.rate.toString()}%<span className="ml-1 text-xs text-zinc-400">{l.rule.repId ? "own" : `${l.rule.repType} default`}</span></Td>
                <Td align="right" className={l.amount.lt(0) ? "text-red-700" : "font-medium"}>{formatBDT(l.amount.toString())}</Td>
              </tr>
            ))}
            {st.lines.length > 0 && (
              <tr className="bg-zinc-50 font-semibold">
                <Td colSpan={3}>Total</Td>
                <Td align="right">{formatBDT(st.base.toString())}</Td>
                <Td />
                <Td align="right">{formatBDT(st.amount.toString())}</Td>
              </tr>
            )}
          </TBody>
        </Table>
      </Card>
      <Card>
        <div className="border-b border-zinc-100 px-4 py-3 text-sm font-semibold text-zinc-800">Events counted by this statement</div>
        <Table>
          <THead><tr><Th>Date</Th><Th>Event</Th><Th>Invoice</Th><Th>Document</Th><Th align="right">Amount</Th></tr></THead>
          <TBody>
            {st.events.length === 0 && <EmptyRow colSpan={5}>No new events.</EmptyRow>}
            {st.events.map((e) => (
              <tr key={e.id}>
                <Td className="text-xs">{formatDate(e.date)}</Td>
                <Td className="text-xs">{KIND[e.kind as keyof typeof KIND] ?? e.kind}</Td>
                <Td className="font-mono text-xs">{e.sale.invoiceNo}</Td>
                <Td className="font-mono text-xs">{e.payment?.receiptNo ?? e.salesReturn?.returnNo ?? ""}</Td>
                <Td align="right">{formatBDT(e.amount.toString())}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <p className="border-t border-zinc-100 px-4 py-3 text-xs text-zinc-500">Per invoice, the commissionable value is the collected amount up to the goods value after discounts, less goods taken back by returns. A line is the change of that value on its date, at the rate in force on that date. Posted statements never change; later corrections appear in the next statement.</p>
      </Card>
    </>
  );
}
