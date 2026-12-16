import Link from "next/link";
import { Download } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listPendingLines } from "@/server/modules/sales/orders";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { SearchBox } from "@/components/ui/filters";
import { formatNumber } from "@/lib/money";
import { formatDate } from "@/lib/dates";

export const metadata = { title: "Pending order quantities" };

const btn = "inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50";

export default async function PendingPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("orders");
  if (!allowed) return <AccessDenied />;
  const { search } = await searchParams;
  const rows = await listPendingLines({ search });
  return (
    <>
      <PageHeader title="Pending order quantities" description="Quantities ordered on confirmed orders and not yet invoiced. Shown for information: nothing is reserved."
        actions={can(auth, "orders", "EXPORT") && <a href={`/api/v1/orders/pending/export?search=${encodeURIComponent(search ?? "")}`} className={btn}><Download className="h-4 w-4" />Export CSV</a>} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3"><SearchBox placeholder="Order no., customer or product" /></div>
        <Table>
          <THead><tr><Th>Order</Th><Th>Date</Th><Th>Delivery</Th><Th>Customer</Th><Th>Product</Th><Th align="right">Ordered</Th><Th align="right">Invoiced</Th><Th align="right">Pending</Th><Th align="right">In stock</Th><Th align="right">All open orders</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={10}>Nothing pending.</EmptyRow>}
            {rows.map((r) => {
              const d = r.product.allowDecimal ? 3 : 0;
              const short = Number(r.pendingAllOrders) > Number(r.stock);
              return (
                <tr key={r.id}>
                  <Td><Link href={`/orders/${r.order.id}`} className="font-medium text-brand-700 hover:underline">{r.order.orderNo}</Link></Td>
                  <Td>{formatDate(r.order.date)}</Td>
                  <Td className="text-xs">{r.order.deliveryDate ? formatDate(r.order.deliveryDate) : "—"}</Td>
                  <Td>{r.order.customer.name}</Td>
                  <Td><span className="font-medium">{r.product.name}</span> <span className="text-xs text-zinc-500">{r.product.code}</span></Td>
                  <Td align="right">{formatNumber(r.ordered, d)}</Td>
                  <Td align="right">{formatNumber(r.invoiced, d)}</Td>
                  <Td align="right" className="font-medium">{formatNumber(r.pending, d)} {r.product.unit}</Td>
                  <Td align="right" className={short ? "text-red-600" : undefined}>{formatNumber(r.stock, d)}</Td>
                  <Td align="right">{formatNumber(r.pendingAllOrders, d)}</Td>
                </tr>
              );
            })}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
