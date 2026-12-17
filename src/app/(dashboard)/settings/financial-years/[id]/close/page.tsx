import Link from "next/link";
import { notFound } from "next/navigation";
import { CheckCircle2, XCircle } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { closeCheck } from "@/server/modules/accounting/period";
import { isSystemAdmin } from "@/server/modules/approvals/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { CloseRequestButton } from "../../period-actions";

export const metadata = { title: "Year-end close" };

export default async function CloseYearPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("accounting");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  let c: Awaited<ReturnType<typeof closeCheck>>;
  try { c = await closeCheck(prisma, id); } catch (e) { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; }
  const pending = await prisma.approvalRequest.findFirst({ where: { entity: "FinancialYear", entityId: id, status: "PENDING" }, include: { requestedBy: { select: { fullName: true } } } });
  const f = c.financialYear;
  const n = (v: string) => formatBDT(v);
  return (
    <>
      <PageHeader title={`Year-end close: ${f.name}`}
        description={<span><Link href="/settings/financial-years" className="text-brand-700 hover:underline">← Financial years</Link> · {formatDate(f.startDate)} to {formatDate(f.endDate)}</span>}
        actions={isSystemAdmin(auth) && !f.isClosed && !pending && <CloseRequestButton id={f.id} name={f.name} ready={c.ready} warnings={c.warnings} />} />
      {f.isClosed && <Alert tone="info" className="mb-4">{f.name} is closed. It can never be reopened.</Alert>}
      {pending && <Alert tone="warning" className="mb-4">{pending.type === "YEAR_END_CLOSE" ? "Close" : "Unlock"} request by {pending.requestedBy.fullName} is waiting for a second Admin in <Link href="/accounting/approvals" className="underline">Accounting → Approvals</Link>.</Alert>}
      {c.warnings.map((w) => <Alert key={w} tone="warning" className="mb-4">{w}</Alert>)}
      <Card className="mb-4">
        <CardHeader title={<span className="flex items-center gap-2">Before closing {c.ready ? <Badge tone="green">ready</Badge> : <Badge tone="amber">not ready</Badge>}</span>} />
        <CardBody>
          <ul className="space-y-2">
            {c.checks.map((x) => (
              <li key={x.key} className="flex items-start gap-2 text-sm">
                {x.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 text-green-600" aria-label="Passed" /> : <XCircle className="mt-0.5 h-4 w-4 text-red-600" aria-label="Failed" />}
                <span><span className="font-medium">{x.label}</span><span className="block text-xs text-zinc-500">{x.detail}</span></span>
              </li>
            ))}
          </ul>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title={`Closing entry on ${formatDate(f.endDate)}`} />
        <CardBody className="text-sm text-zinc-600">
          Net {Number(c.preview.netProfit) < 0 ? "loss" : "profit"} for the year {n(c.preview.netProfit)} goes to Retained Earnings; Drawings of {n(c.preview.drawings)} go to Capital.
          The year&apos;s profit and loss statement keeps showing its figures.
        </CardBody>
        <Table>
          <THead><tr><Th>Code</Th><Th>Account</Th><Th align="right">Debit</Th><Th align="right">Credit</Th></tr></THead>
          <TBody>
            {c.preview.lines.length === 0 && <EmptyRow colSpan={4}>Nothing to close: no income, expense or drawings in the year.</EmptyRow>}
            {c.preview.lines.map((l) => <tr key={l.accountId}><Td className="font-mono text-xs">{l.code}</Td><Td>{l.name}</Td><Td align="right">{l.debit !== "0.00" ? n(l.debit) : ""}</Td><Td align="right">{l.credit !== "0.00" ? n(l.credit) : ""}</Td></tr>)}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
