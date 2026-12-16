import { settlementText } from "@/lib/sales-calc";
import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { getSalesReturn } from "@/server/modules/sales/returns";
import { isDraftNo } from "@/server/modules/sales/service";
import { getCompany } from "@/server/modules/settings/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td } from "@/components/ui/table";
import { formatBDT, formatNumber } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { StatusBadge } from "../../badges";
import { DeleteDraftButton, PrintButton } from "../../../purchases/purchase-actions";
import { PostSalesReturnButton } from "./post-return";

export const metadata = { title: "Sales return" };

export default async function SalesReturnPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("sales");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const r = await getSalesReturn(id).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const company = await getCompany();
  const draft = r.status === "DRAFT";
  return (
    <>
      <div className="hidden print:mb-4 print:block">
        <p className="text-lg font-semibold">{company.name}</p>
        <p className="text-xs">{company.address}{company.mobile ? ` · ${company.mobile}` : ""}</p>
        <p className="mt-2 text-base font-semibold">Sales return {r.returnNo}</p>
      </div>
      <PageHeader
        title={draft ? "Draft sales return" : `Sales return ${r.returnNo}`}
        description={<>{r.customer.name} · {formatDate(r.date)} · against {r.sale ? <Link className="text-brand-700 hover:underline" href={`/sales/${r.sale.id}`}>{r.sale.invoiceNo}</Link> : "—"} <StatusBadge status={r.status} /></>}
        actions={<div className="flex flex-wrap items-start gap-2 print:hidden">
          {draft && can(auth, "sales", "DELETE") && <DeleteDraftButton path={`/api/v1/sales-returns/${id}`} back={r.sale ? `/sales/${r.sale.id}` : "/sales/returns"} />}
          {draft && can(auth, "sales", "POST") && <PostSalesReturnButton id={id} />}
          {!draft && <PrintButton />}
        </div>}
      />
      <Card className="mb-4">
        <Table>
          <THead><tr><Th>Product</Th><Th align="right">Qty</Th><Th align="right">Credit rate</Th><Th align="right">Credit (৳)</Th></tr></THead>
          <TBody>{r.items.map((i) => (
            <tr key={i.id}>
              <Td><span className="font-medium">{i.product.name}</span> <span className="text-xs text-zinc-500">{i.product.code}</span></Td>
              <Td align="right">{formatNumber(i.qty.toString(), i.product.unit.allowDecimal ? 3 : 0)} {i.product.unit.shortName}</Td>
              <Td align="right">{formatNumber(i.rate.toString(), 2)}</Td>
              <Td align="right">{formatBDT(i.lineTotal.toString(), { symbol: false })}</Td>
            </tr>
          ))}</TBody>
        </Table>
      </Card>
      <Card><CardBody className="grid gap-2 text-sm sm:grid-cols-2">
        <div><span className="text-zinc-500">Settlement: </span>{r.status === "POSTED"
          ? settlementText({ refund: r.refundAccountName, refunded: r.refundAmount.toString(), credited: r.total.minus(r.refundAmount).minus(r.roundOffAmount).toString(), roundOff: r.roundOffAmount.toString() }, (x) => formatBDT(x, { symbol: false }))
          : r.refundAccountName ? `Clears what is due on the invoice first; any rest refunded from ${r.refundAccountName}` : "Credit on customer account"}</div>
        <div className="sm:text-right"><span className="text-zinc-500">Total credit: </span><span className="font-semibold">{formatBDT(r.total.toString())}</span></div>
        <div><span className="text-zinc-500">Goods: </span>{r.restock ? "Put back into stock" : "Damaged, written off"}</div>
        <div className="sm:text-right text-xs text-zinc-500">Entered by {r.createdByName}{r.journalEntry ? ` · Journal ${r.journalEntry.entryNo}` : ""}</div>
        {r.reason && <div className="sm:col-span-2"><span className="text-zinc-500">Reason: </span>{r.reason}</div>}
      </CardBody></Card>
      {draft && <p className="mt-3 text-xs text-zinc-500 print:hidden">{isDraftNo(r.returnNo) && "A number is assigned when the return is posted. "}The credit is checked again against the invoice when the return is posted. Posted returns cannot be changed or deleted.</p>}
    </>
  );
}
