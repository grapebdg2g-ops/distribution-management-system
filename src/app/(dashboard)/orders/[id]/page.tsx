import Link from "next/link";
import { notFound } from "next/navigation";
import { FileText, Pencil } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { officeCan, scopeOf } from "@/server/modules/sr/scope";
import { can } from "@/server/auth/session";
import { getOrder, isDraftOrderNo, pendingByProduct } from "@/server/modules/sales/orders";
import { isDraftNo } from "@/server/modules/sales/service";
import { getCompany } from "@/server/modules/settings/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td } from "@/components/ui/table";
import { D, dec, formatBDT, formatNumber, qtyStr } from "@/lib/money";
import { dbDateToISO, formatDate } from "@/lib/dates";
import { StatusBadge } from "../../sales/badges";
import { DeleteDraftButton, PrintButton } from "../../purchases/purchase-actions";
import { OrderStatusBadge } from "../badges";
import { CancelOrderDialog, ConfirmOrderButton } from "../order-actions";

export const metadata = { title: "Sales order" };

const btn = "inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50 print:hidden";

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("orders", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const o = await getOrder(id, scopeOf(auth)).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const [company, pending] = await Promise.all([getCompany(), pendingByProduct(o.items.map((i) => i.productId))]);
  const draft = o.status === "DRAFT";
  const open = o.status === "CONFIRMED" || o.status === "PARTIALLY_INVOICED";
  const dp = (allow: boolean) => (allow ? 3 : 0);
  return (
    <>
      <div className="hidden print:mb-4 print:block">
        <p className="text-lg font-semibold">{company.name}</p>
        <p className="text-xs">{company.address}{company.mobile ? ` · ${company.mobile}` : ""}</p>
        <p className="mt-2 text-base font-semibold">Sales order {o.orderNo}</p>
      </div>
      <PageHeader
        title={draft ? "Draft sales order" : `Sales order ${o.orderNo}`}
        description={<>{o.customer.name} · {formatDate(dbDateToISO(o.date))} · {o.channel.toLowerCase()} <OrderStatusBadge status={o.status} /></>}
        actions={<div className="flex flex-wrap items-start gap-2 print:hidden">
          {draft && can(auth, "orders", "EDIT") && <Link href={`/orders/${id}/edit`} className={btn}><Pencil className="h-4 w-4" />Edit</Link>}
          {draft && officeCan(auth, "orders", "DELETE") && <DeleteDraftButton path={`/api/v1/orders/${id}`} back="/orders" />}
          {draft && officeCan(auth, "orders", "POST") && <ConfirmOrderButton id={id} />}
          {open && officeCan(auth, "sales", "CREATE") && <Link href={`/sales/new?orderId=${id}`} className={btn}><FileText className="h-4 w-4" />Make invoice</Link>}
          {open && officeCan(auth, "orders", "APPROVE") && <CancelOrderDialog id={id} />}
          {!draft && <PrintButton />}
        </div>}
      />
      <Card className="mb-4">
        <Table>
          <THead><tr><Th>Product</Th><Th align="right">Ordered</Th><Th align="right">Invoiced</Th><Th align="right">Pending</Th><Th align="right">In stock</Th><Th align="right">Rate</Th><Th align="right">Discount</Th><Th align="right">Amount (৳)</Th></tr></THead>
          <TBody>{o.items.map((i) => {
            const stock = i.product.inventory.reduce((a, x) => a.plus(dec(x.qtyOnHand.toString())), new D(0));
            const left = dec(i.qty.toString()).minus(dec(i.invoicedQty.toString()));
            const all = pending.get(i.productId) ?? new D(0);
            const d = dp(i.product.unit.allowDecimal);
            return (
              <tr key={i.id}>
                <Td><span className="font-medium">{i.product.name}</span> <span className="text-xs text-zinc-500">{i.product.code}</span>
                  {i.rate.toString() !== i.listRate.toString() && <div className="text-xs text-amber-700">List ৳ {formatNumber(i.listRate.toString(), 2)}</div>}</Td>
                <Td align="right">{formatNumber(i.qty.toString(), d)} {i.product.unit.shortName}</Td>
                <Td align="right">{formatNumber(i.invoicedQty.toString(), d)}</Td>
                <Td align="right">{formatNumber(qtyStr(left), d)}</Td>
                <Td align="right" className={open && left.gt(stock) ? "text-red-600" : undefined}>
                  {formatNumber(qtyStr(stock), d)}
                  {open && all.gt(0) && <div className="text-xs text-zinc-500">all open orders {formatNumber(qtyStr(all), d)}</div>}
                </Td>
                <Td align="right">{formatNumber(i.rate.toString(), 2)}</Td>
                <Td align="right">{formatNumber(i.discount.toString(), 2)}</Td>
                <Td align="right">{formatBDT(dec(i.qty.toString()).mul(dec(i.rate.toString())).minus(dec(i.discount.toString())).toFixed(2), { symbol: false })}</Td>
              </tr>
            );
          })}</TBody>
        </Table>
      </Card>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2"><CardBody className="grid gap-2 text-sm sm:grid-cols-2">
          <div><span className="text-zinc-500">SR / DSR: </span>{o.salesRep ? `${o.salesRep.employee.name} (${o.salesRep.code})` : "—"}</div>
          <div><span className="text-zinc-500">Delivery date: </span>{o.deliveryDate ? formatDate(dbDateToISO(o.deliveryDate)) : "—"}</div>
          <div><span className="text-zinc-500">Entered by: </span>{o.createdByName}</div>
          <div><span className="text-zinc-500">Order total: </span><span className="font-semibold">{formatBDT(o.total.toString())}</span></div>
          {o.note && <div className="sm:col-span-2"><span className="text-zinc-500">Note: </span>{o.note}</div>}
          {open && <p className="text-xs text-zinc-500 sm:col-span-2">Nothing is reserved for this order. Stock is checked when an invoice made from it is posted.</p>}
        </CardBody></Card>
        <Card>
          <CardHeader title="Invoices from this order" />
          <CardBody className="space-y-1 text-sm">
            {o.sales.length === 0 && <p className="text-zinc-500">None yet.</p>}
            {o.sales.map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-2">
                <Link href={`/sales/${s.id}`} className="text-brand-700 hover:underline">{isDraftNo(s.invoiceNo) ? "Draft invoice" : s.invoiceNo}</Link>
                <span className="text-xs text-zinc-500">{formatDate(dbDateToISO(s.date))} · {formatBDT(s.grandTotal.toString())} <StatusBadge status={s.status} /></span>
              </div>
            ))}
          </CardBody>
        </Card>
      </div>
      {draft && isDraftOrderNo(o.orderNo) && <p className="mt-3 text-xs text-zinc-500 print:hidden">A number is assigned when the order is confirmed.</p>}
    </>
  );
}
