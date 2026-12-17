import { settlementText } from "@/lib/sales-calc";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Pencil, Receipt, Undo2, Wallet } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { officeCan, scopeOf } from "@/server/modules/sr/scope";
import { getSale, isDraftNo } from "@/server/modules/sales/service";
import { moneyAccountOptions } from "@/server/modules/purchases/service";
import { getCompany } from "@/server/modules/settings/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { formatBDT, formatNumber } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { APPROVAL_LABELS } from "@/server/modules/approvals/service";
import { DeliveryBadge, PaymentBadge, StatusBadge } from "../badges";
import { DeleteDraftButton, PrintButton, ReverseDialog } from "../../purchases/purchase-actions";
import { DeliveryDialog, PostSaleDialog, RequestApprovalDialog, WithdrawApprovalsButton } from "../sale-actions";

export const metadata = { title: "Invoice" };

const btn = "inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50 print:hidden";

export default async function SalePage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("sales", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const s = await getSale(id, scopeOf(auth)).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const [accounts, company] = await Promise.all([moneyAccountOptions(), getCompany()]);
  const draft = s.status === "DRAFT";
  const posted = s.status === "POSTED";
  const pending = s.approvals.filter((a) => a.status === "PENDING");
  const approvedTypes = new Set(s.approvals.filter((a) => a.status === "APPROVED").map((a) => a.type));
  const mayRequest = officeCan(auth, "sales", "CREATE") || officeCan(auth, "sales", "POST");
  const decimals = (allow: boolean) => (allow ? 3 : 0);
  return (
    <>
      <div className="hidden print:mb-4 print:block">
        <p className="text-lg font-semibold">{company.name}</p>
        <p className="text-xs">{company.address}{company.mobile ? ` · ${company.mobile}` : ""}</p>
        <p className="mt-2 text-base font-semibold">Invoice {s.invoiceNo}</p>
      </div>
      <PageHeader
        title={draft ? "Draft invoice" : `Invoice ${s.invoiceNo}`}
        description={<>{s.customer.name} · {formatDate(s.date)} · {s.channel.toLowerCase()} <StatusBadge status={s.status} /> {posted && <><PaymentBadge status={s.paymentStatus} /> <DeliveryBadge status={s.deliveryStatus} /></>}</>}
        actions={<div className="flex flex-wrap items-center gap-2 print:hidden">
          {draft && !pending.length && officeCan(auth, "sales", "EDIT") && <Link href={`/sales/${id}/edit`} className={btn}><Pencil className="h-4 w-4" />Edit</Link>}
          {draft && officeCan(auth, "sales", "DELETE") && <DeleteDraftButton path={`/api/v1/sales/${id}`} back="/sales" />}
          {draft && pending.length > 0 && officeCan(auth, "sales", "EDIT") && <WithdrawApprovalsButton id={id} />}
          {draft && !pending.length && mayRequest && s.belowCost.length > 0 && !approvedTypes.has("PRICE_BELOW_COST") && <RequestApprovalDialog id={id} type="PRICE_BELOW_COST" label="Request below-cost approval" />}
          {draft && !pending.length && mayRequest && s.credit?.exceeded && !approvedTypes.has("CREDIT_LIMIT_OVERRIDE") && <RequestApprovalDialog id={id} type="CREDIT_LIMIT_OVERRIDE" label="Request credit override" />}
          {draft && !pending.length && officeCan(auth, "sales", "POST") && <PostSaleDialog id={id} grandTotal={formatNumber(s.grandTotal.toString(), 2)} accounts={accounts} walkIn={s.customer.isWalkIn} />}
          {posted && !s.customer.isWalkIn && s.due && Number(s.due.due) > 0 && officeCan(auth, "sales", "POST") && <Link href={`/sales/collections/new?customerId=${s.customerId}&saleId=${id}`} className={btn}><Wallet className="h-4 w-4" />Collect</Link>}
          {posted && s.vatAmount.isZero() && officeCan(auth, "sales", "CREATE") && <Link href={`/sales/returns/new?saleId=${id}`} className={btn}><Undo2 className="h-4 w-4" />Return goods</Link>}
          {posted && officeCan(auth, "sales", "EDIT") && <DeliveryDialog id={id} current={s.deliveryStatus} />}
          {posted && officeCan(auth, "sales", "APPROVE") && <ReverseDialog path={`/api/v1/sales/${id}/reverse`} what="invoice" note="Only possible while no return, later collection or later stock movement depends on it. A payment taken at sale is refunded from the same account." />}
          {!draft && <Link href={`/sales/${id}/receipt`} className={btn}><Receipt className="h-4 w-4" />80 mm receipt</Link>}
          {!draft && <PrintButton />}
        </div>}
      />

      {draft && pending.length > 0 && <Alert tone="warning" className="mb-4 print:hidden">Waiting for approval: {pending.map((p) => APPROVAL_LABELS[p.type].toLowerCase()).join(", ")}. The draft cannot be edited or posted until it is decided or withdrawn.</Alert>}
      {draft && s.belowCost.length > 0 && (
        <Alert tone={approvedTypes.has("PRICE_BELOW_COST") ? "success" : "error"} className="mb-4 print:hidden">
          {approvedTypes.has("PRICE_BELOW_COST") ? "Below-cost price approved. Another user than the approver may post it." : "Some lines are below cost (net price under the average cost). Posting needs another person's approval, whoever enters it."}
          <ul className="mt-1 list-disc pl-5 text-xs">
            {s.belowCost.map((l) => <li key={l.saleItemId}>{l.name}: net ৳ {formatNumber(l.netUnit, 2)} per unit, average cost ৳ {formatNumber(l.wac, 2)} (loss ৳ {formatNumber(l.lossPerUnit, 2)} per unit)</li>)}
          </ul>
        </Alert>
      )}
      {draft && s.credit?.exceeded && (
        <Alert tone={approvedTypes.has("CREDIT_LIMIT_OVERRIDE") ? "success" : "warning"} className="mb-4 print:hidden">
          {approvedTypes.has("CREDIT_LIMIT_OVERRIDE") ? "Credit override approved. " : ""}
          Credit limit ৳ {formatNumber(s.credit.limit, 2)}; balance ৳ {formatNumber(s.credit.balance, 2)}; after this invoice on credit ৳ {formatNumber(s.credit.exposure, 2)}.
          {!approvedTypes.has("CREDIT_LIMIT_OVERRIDE") && " Take a payment at posting or request a credit override."}
        </Alert>
      )}
      {draft && s.approvals.some((a) => a.status === "REJECTED") && !pending.length && (
        <Alert tone="error" className="mb-4 print:hidden">Last request rejected{s.approvals.find((a) => a.status === "REJECTED")?.decisionNote ? `: ${s.approvals.find((a) => a.status === "REJECTED")!.decisionNote}` : ""}.</Alert>
      )}

      <Card className="mb-4">
        <Table>
          <THead><tr><Th>Product</Th><Th align="right">Qty</Th><Th align="right">Rate</Th><Th align="right">Discount</Th><Th align="right">Line total</Th>{draft && <Th align="right">In stock</Th>}{posted && <Th align="right">Returned</Th>}</tr></THead>
          <TBody>
            {s.items.map((i) => (
              <tr key={i.id}>
                <Td><span className="font-medium text-zinc-900">{i.product.name}</span> <span className="text-xs text-zinc-500">{i.product.code}</span></Td>
                <Td align="right">{formatNumber(i.qty.toString(), decimals(i.product.unit.allowDecimal))} {i.product.unit.shortName}</Td>
                <Td align="right">
                  {formatNumber(i.rate.toString(), 2)}
                  {!i.rate.equals(i.listRate) && <div className="text-xs text-amber-700 print:hidden">list {formatNumber(i.listRate.toString(), 2)} · set by {s.rateSetBy[i.id] ?? "—"}</div>}
                </Td>
                <Td align="right">{formatNumber(i.discount.toString(), 2)}</Td>
                <Td align="right">{formatBDT(i.lineTotal.toString(), { symbol: false })}</Td>
                {draft && <Td align="right" className={Number(s.stockOnHand[i.productId] ?? 0) < Number(i.qty) ? "text-red-600" : "text-zinc-600"}>{formatNumber(s.stockOnHand[i.productId] ?? "0", decimals(i.product.unit.allowDecimal))}</Td>}
                {posted && <Td align="right">{Number(s.returnedQty[i.id] ?? 0) ? formatNumber(s.returnedQty[i.id], decimals(i.product.unit.allowDecimal)) : "—"}</Td>}
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {!draft && (
            <Card className="print:hidden">
              <CardHeader title="Payments" />
              <Table>
                <THead><tr><Th>Date</Th><Th>Receipt</Th><Th>Account</Th><Th align="right">Applied (৳)</Th></tr></THead>
                <TBody>
                  {s.allocations.length === 0 && <EmptyRow colSpan={4}>No payments yet.</EmptyRow>}
                  {s.allocations.map((a) => (
                    <tr key={a.paymentId} className={a.payment.status === "REVERSED" ? "text-zinc-400 line-through" : ""}>
                      <Td>{formatDate(a.payment.date)}</Td>
                      <Td className="font-mono text-xs">{a.payment.receiptNo}{a.payment.atSaleId === id ? " (at sale)" : ""}{a.payment.status === "REVERSED" && " (reversed)"}</Td>
                      <Td>{a.payment.moneyAccount?.name ?? "SR/DSR (field collection)"}</Td>
                      <Td align="right">{formatBDT(a.amount.toString(), { symbol: false })}</Td>
                    </tr>
                  ))}
                </TBody>
              </Table>
            </Card>
          )}
          {s.returns.length > 0 && (
            <Card className="print:hidden">
              <CardHeader title="Returns" />
              <Table>
                <THead><tr><Th>Date</Th><Th>Return</Th><Th>Settled as</Th><Th align="right">Credit (৳)</Th><Th>Status</Th></tr></THead>
                <TBody>{s.returns.map((r) => (
                  <tr key={r.id}>
                    <Td>{formatDate(r.date)}</Td>
                    <Td><Link href={`/sales/returns/${r.id}`} className="text-brand-700 hover:underline">{isDraftNo(r.returnNo) ? "Draft" : r.returnNo}</Link></Td>
                    <Td className="text-xs">{r.status === "POSTED" ? settlementText({ refunded: r.refundAmount.toString(), credited: r.total.minus(r.refundAmount).minus(r.roundOffAmount).toString(), roundOff: r.roundOffAmount.toString() }, (x) => formatBDT(x, { symbol: false })) : r.refundAccountId ? "Refund of any rest" : "Credit to customer"}</Td>
                    <Td align="right">{formatBDT(r.total.toString(), { symbol: false })}</Td>
                    <Td><StatusBadge status={r.status} /></Td>
                  </tr>
                ))}</TBody>
              </Table>
            </Card>
          )}
          {s.approvals.length > 0 && (
            <Card className="print:hidden">
              <CardHeader title="Approval requests" />
              <Table>
                <THead><tr><Th>Requested</Th><Th>Type</Th><Th>Reason</Th><Th>Status</Th></tr></THead>
                <TBody>{s.approvals.map((a) => (
                  <tr key={a.id}>
                    <Td className="text-xs">{a.requestedBy.fullName}<br />{formatDateTime(a.createdAt)}</Td>
                    <Td className="text-xs">{APPROVAL_LABELS[a.type]}</Td>
                    <Td className="text-sm">{a.reason}{a.decisionNote && <div className="text-xs text-zinc-500">{a.decisionNote}</div>}</Td>
                    <Td><Badge tone={a.status === "APPROVED" ? "green" : a.status === "PENDING" ? "amber" : a.status === "REJECTED" ? "red" : "gray"}>{a.status.toLowerCase()}</Badge>{a.decidedBy && <div className="text-xs text-zinc-500">{a.decidedBy.fullName}</div>}</Td>
                  </tr>
                ))}</TBody>
              </Table>
            </Card>
          )}
          {s.note && <Card><CardBody><p className="text-xs uppercase text-zinc-500">Note</p><p className="mt-1 text-sm">{s.note}</p></CardBody></Card>}
        </div>
        <Card>
          <CardHeader title="Summary" />
          <CardBody className="space-y-2 text-sm">
            <Line label="Subtotal" v={s.subtotal.toString()} />
            {!s.invoiceDiscount.isZero() && <Line label="Invoice discount" v={`-${s.invoiceDiscount.toString()}`} />}
            {!s.vatAmount.isZero() && <Line label="VAT" v={s.vatAmount.toString()} />}
            {!s.deliveryCharge.isZero() && <Line label="Delivery charge" v={s.deliveryCharge.toString()} />}
            {!s.roundOff.isZero() && <Line label="Round-off" v={s.roundOff.toString()} />}
            <Line label="Grand total" v={s.grandTotal.toString()} strong />
            {!draft && <Line label="Paid at sale" v={s.paidAtSale.toString()} />}
            {posted && s.due && <Line label="Due now" v={s.due.due} strong />}
            <hr className="border-zinc-100" />
            <dl className="space-y-1 text-xs text-zinc-500">
              <div>Customer: {s.customer.code} · {s.customer.mobile}{s.customer.address ? ` · ${s.customer.address}` : ""}</div>
              {s.salesRep && <div>SR / DSR: {s.salesRep.employee.name} ({s.salesRep.code})</div>}
              {s.order && <div>Order: <Link href={`/orders/${s.order.id}`} className="text-brand-700 hover:underline print:no-underline">{s.order.orderNo}</Link></div>}
              <div>Created by {s.names.createdBy} on {formatDateTime(s.createdAt)}</div>
              {s.names.postedBy && <div>Posted by {s.names.postedBy}{s.postedAt ? ` on ${formatDateTime(s.postedAt)}` : ""}</div>}
              {s.creditOverride && <div>Credit override approved by {s.names.creditApprovedBy}</div>}
              {s.names.deliveredBy && <div>Delivered by {s.names.deliveredBy}{s.deliveredAt ? ` on ${formatDateTime(s.deliveredAt)}` : ""}</div>}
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
