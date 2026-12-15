import Link from "next/link";
import { notFound } from "next/navigation";
import { Pencil, PackageMinus } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { getPurchase, isDraftNo, moneyAccountOptions } from "@/server/modules/purchases/service";
import { getCompany, getSettings } from "@/server/modules/settings/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Alert } from "@/components/ui/alert";
import { formatBDT, formatNumber } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { StatusBadge, PaymentBadge } from "../badges";
import { DeleteDraftButton, PostPurchaseDialog, PrintButton, ReverseDialog } from "../purchase-actions";
import { SupplierPaymentDialog } from "../payments/payment-dialog";

export const metadata = { title: "Purchase" };

const btn = "inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50 print:hidden";

export default async function PurchasePage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("purchases");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const p = await getPurchase(id).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const [accounts, company, settings] = await Promise.all([moneyAccountOptions(), getCompany(), getSettings()]);
  const draft = p.status === "DRAFT";
  const posted = p.status === "POSTED";
  const title = draft ? "Draft purchase" : `Purchase ${p.purchaseNo}`;
  const returnable = p.items.some((i) => Number(i.qty) > Number(i.returnedQty));
  const due = Number(p.due ?? 0);
  return (
    <>
      <div className="hidden print:block print:mb-4"><p className="text-lg font-semibold">{company.name}</p><p className="text-xs">{company.address}</p></div>
      <PageHeader
        title={title}
        description={<>{p.supplier.companyName} · {formatDate(p.date)}{p.supplierInvoiceNo ? ` · Supplier invoice ${p.supplierInvoiceNo}` : ""} <StatusBadge status={p.status} /> {posted && <PaymentBadge status={p.paymentStatus} />}</>}
        actions={<div className="flex flex-wrap items-center gap-2 print:hidden">
          {draft && can(auth, "purchases", "EDIT") && <Link href={`/purchases/${id}/edit`} className={btn}><Pencil className="h-4 w-4" />Edit</Link>}
          {draft && can(auth, "purchases", "DELETE") && <DeleteDraftButton path={`/api/v1/purchases/${id}`} back="/purchases" />}
          {draft && can(auth, "purchases", "POST") && <PostPurchaseDialog id={id} grandTotal={formatNumber(p.grandTotal.toString(), 2)} accounts={accounts} />}
          {posted && due > 0 && can(auth, "purchases", "POST") && <SupplierPaymentDialog suppliers={[{ id: p.supplierId, name: p.supplier.companyName }]} accounts={accounts} supplierId={p.supplierId} purchaseId={id} due={p.due ?? undefined} label="Pay" />}
          {posted && returnable && can(auth, "purchases", "CREATE") && <Link href={`/purchases/returns/new?purchaseId=${id}`} className={btn}><PackageMinus className="h-4 w-4" />Return goods</Link>}
          {posted && can(auth, "purchases", "APPROVE") && <ReverseDialog path={`/api/v1/purchases/${id}/reverse`} what="purchase" note="Only possible while no payment, return or later stock movement depends on it." />}
          {!draft && <PrintButton />}
        </div>}
      />
      {draft && p.approval?.status === "PENDING" && <Alert tone="warning" className="mb-4">This purchase is back-dated and waiting for an Admin’s approval. Post it again once it is approved.</Alert>}
      {draft && p.approval?.status === "APPROVED" && <Alert tone="success" className="mb-4">Back-dating approved. You can post it now.</Alert>}
      {draft && p.approval?.status === "REJECTED" && <Alert tone="error" className="mb-4">Back-dating was rejected{p.approval.decisionNote ? `: ${p.approval.decisionNote}` : ""}. Change the date or ask again by posting.</Alert>}

      <Card className="mb-4">
        <Table>
          <THead><tr><Th>Product</Th><Th align="right">Qty</Th><Th align="right">Rate</Th><Th align="right">Discount</Th><Th align="right">Line total</Th><Th align="right">Stock value</Th><Th align="right">Landed unit cost</Th>{posted && <Th align="right">Returned</Th>}</tr></THead>
          <TBody>
            {p.items.map((i) => (
              <tr key={i.id}>
                <Td><span className="font-medium text-zinc-900">{i.product.name}</span> <span className="text-xs text-zinc-500">{i.product.code}</span></Td>
                <Td align="right">{formatNumber(i.qty.toString(), i.product.unit.allowDecimal ? 3 : 0)} {i.product.unit.shortName}</Td>
                <Td align="right">{formatNumber(i.rate.toString(), 2)}</Td>
                <Td align="right">{formatNumber(i.discount.toString(), 2)}</Td>
                <Td align="right">{formatBDT(i.lineTotal.toString(), { symbol: false })}</Td>
                <Td align="right">{formatBDT(i.landedValue.toString(), { symbol: false })}</Td>
                <Td align="right" className="text-zinc-600">{formatNumber(i.landedUnitCost.toString(), 4)}</Td>
                {posted && <Td align="right">{Number(i.returnedQty) ? formatNumber(i.returnedQty, i.product.unit.allowDecimal ? 3 : 0) : "—"}</Td>}
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {p.costs.length > 0 && (
            <Card>
              <CardHeader title="Extra costs" action={<span className="text-xs text-zinc-500" data-testid="cost-allocation">{allocationNote(p.status, p.costAllocation, settings["purchase.landedCostAllocation"])}</span>} />
              <Table>
                <THead><tr><Th>Description</Th><Th>Paid by</Th><Th align="right">Amount</Th></tr></THead>
                <TBody>{p.costs.map((c) => <tr key={c.id}><Td>{c.description}</Td><Td className="text-xs">{c.paidFromAccount ? `Paid from ${c.paidFromAccount.name}` : "Billed by supplier"}</Td><Td align="right">{formatBDT(c.amount.toString(), { symbol: false })}</Td></tr>)}</TBody>
              </Table>
            </Card>
          )}
          {!draft && (
            <Card>
              <CardHeader title="Payments" />
              <Table>
                <THead><tr><Th>Date</Th><Th>Payment</Th><Th>Account</Th><Th align="right">Applied (৳)</Th></tr></THead>
                <TBody>
                  {p.allocations.length === 0 && <EmptyRow colSpan={4}>No payments yet.</EmptyRow>}
                  {p.allocations.map((a) => (
                    <tr key={a.paymentId} className={a.payment.status === "REVERSED" ? "text-zinc-400 line-through" : ""}>
                      <Td>{formatDate(a.payment.date)}</Td><Td className="font-mono text-xs">{a.payment.paymentNo}{a.payment.status === "REVERSED" && " (reversed)"}</Td><Td>{a.payment.moneyAccount.name}</Td><Td align="right">{formatBDT(a.amount.toString(), { symbol: false })}</Td>
                    </tr>
                  ))}
                </TBody>
              </Table>
            </Card>
          )}
          {p.returns.length > 0 && (
            <Card>
              <CardHeader title="Returns" />
              <Table>
                <THead><tr><Th>Date</Th><Th>Return</Th><Th>Settled as</Th><Th align="right">Credit (৳)</Th><Th>Status</Th></tr></THead>
                <TBody>{p.returns.map((r) => (
                  <tr key={r.id}>
                    <Td>{formatDate(r.date)}</Td>
                    <Td><Link href={`/purchases/returns/${r.id}`} className="text-brand-700 hover:underline">{isDraftNo(r.returnNo) ? "Draft" : r.returnNo}</Link></Td>
                    <Td className="text-xs">{r.refundAccountId ? "Refund received" : "Credit on supplier account"}</Td>
                    <Td align="right">{formatBDT(r.total.toString(), { symbol: false })}</Td>
                    <Td><StatusBadge status={r.status} /></Td>
                  </tr>
                ))}</TBody>
              </Table>
            </Card>
          )}
          {p.note && <Card><CardBody><p className="text-xs uppercase text-zinc-500">Note</p><p className="mt-1 text-sm">{p.note}</p></CardBody></Card>}
        </div>
        <Card>
          <CardHeader title="Summary" />
          <CardBody className="space-y-2 text-sm">
            <Line label="Subtotal" v={p.subtotal.toString()} />
            <Line label="Invoice discount" v={`-${p.discount.toString()}`} />
            <Line label="All extra costs" v={p.additionalCost.toString()} />
            <Line label="Payable to supplier" v={p.grandTotal.toString()} strong />
            {posted && <Line label="Due now" v={p.due ?? "0"} strong />}
            <hr className="border-zinc-100" />
            <dl className="space-y-1 text-xs text-zinc-500">
              <div>Warehouse: {p.warehouse.name}</div>
              <div>Created by {p.createdByName} on {formatDateTime(p.createdAt)}</div>
              {p.postedByName && <div>Posted by {p.postedByName}{p.postedAt ? ` on ${formatDateTime(p.postedAt)}` : ""}</div>}
              {p.journalEntry && <div>Journal {p.journalEntry.entryNo}{p.journalEntry.status === "REVERSED" ? " (reversed)" : ""}</div>}
            </dl>
          </CardBody>
        </Card>
      </div>
    </>
  );
}

function Line({ label, v, strong }: { label: string; v: string; strong?: boolean }) {
  return <div className={`flex justify-between ${strong ? "font-semibold text-zinc-900" : "text-zinc-600"}`}><span>{label}</span><span>{formatBDT(v)}</span></div>;
}

const BASIS = { BY_VALUE: "by line value", BY_QUANTITY: "by quantity" } as const;

/** How the extra costs were (or will be) shared over the lines. Posted purchases show the basis frozen at posting. */
function allocationNote(status: string, stored: keyof typeof BASIS | null, current: keyof typeof BASIS) {
  if (status === "DRAFT") return `Shared ${BASIS[current]} (current setting, applied when posted)`;
  return stored ? `Shared ${BASIS[stored]} (recorded at posting)` : "Sharing basis not recorded (posted before it was stored)";
}
