import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { officeCan, scopeOf } from "@/server/modules/sr/scope";
import { getCollection } from "@/server/modules/sales/collections";
import { getCompany } from "@/server/modules/settings/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { formatBDT } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { PrintButton } from "../../../purchases/purchase-actions";
import { ReverseCollectionDialog } from "../reverse-dialog";

export const metadata = { title: "Collection" };

export default async function CollectionPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("sales", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const p = await getCollection(id, scopeOf(auth)).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const company = await getCompany();
  const posted = p.status === "POSTED";
  return (
    <>
      <div className="hidden print:mb-4 print:block">
        <p className="text-lg font-semibold">{company.name}</p>
        <p className="text-xs">{company.address}{company.mobile ? ` · ${company.mobile}` : ""}</p>
        <p className="mt-2 text-base font-semibold">Money receipt {p.receiptNo}</p>
      </div>
      <PageHeader
        title={`Money receipt ${p.receiptNo}`}
        description={<>{p.customer.name} · {formatDate(p.date)} <Badge tone={posted ? "green" : "red"}>{p.status.toLowerCase()}</Badge></>}
        actions={<div className="flex flex-wrap gap-2 print:hidden">
          {posted && !p.atSaleId && officeCan(auth, "sales", "APPROVE") && <ReverseCollectionDialog id={id} />}
          <PrintButton />
        </div>}
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Allocated to invoices" />
          <Table>
            <THead><tr><Th>Invoice</Th><Th>Date</Th><Th align="right">Invoice total (৳)</Th><Th align="right">Applied (৳)</Th></tr></THead>
            <TBody>
              {p.allocations.length === 0 && <EmptyRow colSpan={4}>Not allocated: held as the customer&apos;s credit.</EmptyRow>}
              {p.allocations.map((a) => (
                <tr key={a.saleId}>
                  <Td><Link href={`/sales/${a.sale.id}`} className="text-brand-700 hover:underline print:no-underline">{a.sale.invoiceNo}</Link></Td>
                  <Td>{formatDate(a.sale.date)}</Td>
                  <Td align="right">{formatBDT(a.sale.grandTotal.toString(), { symbol: false })}</Td>
                  <Td align="right">{formatBDT(a.amount.toString(), { symbol: false })}</Td>
                </tr>
              ))}
            </TBody>
          </Table>
          {!posted && <p className="p-3 text-xs text-zinc-500">Reversed: these allocations no longer count, and the invoices are due again.</p>}
        </Card>
        <Card>
          <CardHeader title="Receipt" />
          <CardBody className="space-y-2 text-sm">
            <div className="flex justify-between font-semibold text-zinc-900"><span>Amount received</span><span>{formatBDT(p.amount.toString())}</span></div>
            <div className="flex justify-between text-zinc-600"><span>Allocated</span><span>{formatBDT(p.allocated)}</span></div>
            <div className="flex justify-between text-zinc-600"><span>Held as credit</span><span>{formatBDT(p.unallocated)}</span></div>
            <hr className="border-zinc-100" />
            <dl className="space-y-1 text-xs text-zinc-500">
              <div>Customer: {p.customer.code} · {p.customer.mobile}</div>
              <div>{p.moneyAccount ? `Received into ${p.moneyAccount.name}` : "Field collection: held by the SR/DSR (SR/DSR Receivable)"}{p.reference ? ` · ref ${p.reference}` : ""}</div>
              {p.collectedByRep && <div>Collected by {p.collectedByRep.employee.name} ({p.collectedByRep.code})</div>}
              {p.atSale && <div>Payment at sale of <Link href={`/sales/${p.atSale.id}`} className="text-brand-700 hover:underline">{p.atSale.invoiceNo}</Link></div>}
              {p.note && <div>Note: {p.note}</div>}
              <div>Recorded by {p.createdByName} on {formatDateTime(p.createdAt)}</div>
              <div>Journal {p.journalEntry.entryNo}{p.journalEntry.status === "REVERSED" ? " (reversed)" : ""}</div>
            </dl>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
