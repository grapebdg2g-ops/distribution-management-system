import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { getPurchaseReturn } from "@/server/modules/purchases/returns";
import { isDraftNo } from "@/server/modules/purchases/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td } from "@/components/ui/table";
import { Alert } from "@/components/ui/alert";
import { formatBDT, formatNumber } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { StatusBadge } from "../../badges";
import { DeleteDraftButton, PrintButton } from "../../purchase-actions";
import { PostReturnButton } from "./post-return";

export const metadata = { title: "Purchase return" };

export default async function ReturnPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("purchases");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const r = await getPurchaseReturn(id).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const draft = r.status === "DRAFT";
  return (
    <>
      <PageHeader
        title={draft ? "Draft purchase return" : `Purchase return ${r.returnNo}`}
        description={<>{r.supplier.companyName} · {formatDate(r.date)} · against <Link className="text-brand-700 hover:underline" href={`/purchases/${r.purchase?.id}`}>{r.purchase?.purchaseNo}</Link> <StatusBadge status={r.status} /></>}
        actions={<>
          {draft && can(auth, "purchases", "DELETE") && <DeleteDraftButton path={`/api/v1/purchase-returns/${id}`} back={`/purchases/${r.purchase?.id ?? ""}`} />}
          {draft && can(auth, "purchases", "POST") && <PostReturnButton id={id} />}
          {!draft && <PrintButton />}
        </>}
      />
      {draft && r.approval?.status === "PENDING" && <Alert tone="warning" className="mb-4">This return is back-dated and waiting for an Admin’s approval.</Alert>}
      {draft && r.approval?.status === "REJECTED" && <Alert tone="error" className="mb-4">Back-dating was rejected{r.approval.decisionNote ? `: ${r.approval.decisionNote}` : ""}.</Alert>}
      <Card className="mb-4">
        <Table>
          <THead><tr><Th>Product</Th><Th align="right">Qty</Th><Th align="right">Credit rate</Th><Th align="right">Credit (৳)</Th></tr></THead>
          <TBody>{r.items.map((i) => (
            <tr key={i.id}>
              <Td><span className="font-medium">{i.product.name}</span> <span className="text-xs text-zinc-500">{i.product.code}</span></Td>
              <Td align="right">{formatNumber(i.qty.toString(), 3)} {i.product.unit.shortName}</Td>
              <Td align="right">{formatNumber(i.rate.toString(), 4)}</Td>
              <Td align="right">{formatBDT(i.lineTotal.toString(), { symbol: false })}</Td>
            </tr>
          ))}</TBody>
        </Table>
      </Card>
      <Card><CardBody className="grid gap-2 text-sm sm:grid-cols-2">
        <div><span className="text-zinc-500">Settlement: </span>{r.refundAccountName ? `Refund received into ${r.refundAccountName}` : "Credit on supplier account"}</div>
        <div className="sm:text-right"><span className="text-zinc-500">Total credit: </span><span className="font-semibold">{formatBDT(r.total.toString())}</span></div>
        <div><span className="text-zinc-500">Reason: </span>{r.reason}</div>
        {r.journalEntry && <div className="sm:text-right text-xs text-zinc-500">Journal {r.journalEntry.entryNo}</div>}
      </CardBody></Card>
      {draft && <p className="mt-3 text-xs text-zinc-500">{isDraftNo(r.returnNo) && "A number is assigned when the return is posted. "}Posting removes the stock and credits the supplier.</p>}
    </>
  );
}
