import Link from "next/link";
import { Plus } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { scopeOf } from "@/server/modules/sr/scope";
import { can } from "@/server/auth/session";
import { listOrders, isDraftOrderNo } from "@/server/modules/sales/orders";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { FilterSelect, SearchBox } from "@/components/ui/filters";
import { formatBDT } from "@/lib/money";
import { dbDateToISO, formatDate } from "@/lib/dates";
import { OrderStatusBadge } from "./badges";

export const metadata = { title: "Sales orders" };

const btn = "inline-flex h-10 items-center gap-2 rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700";

export default async function OrdersPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("orders", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const { rows, total } = await listOrders({ ...q, status: params.status }, scopeOf(auth));
  return (
    <>
      <PageHeader title="Sales orders" description="Orders reserve no stock and do not touch the books. Stock is checked when an invoice made from an order is posted."
        actions={can(auth, "orders", "CREATE") && <Link href="/orders/new" className={btn}><Plus className="h-4 w-4" />New order</Link>} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Order no. or customer" />
          <FilterSelect name="status" label="Status" options={[
            { value: "DRAFT", label: "Draft" }, { value: "CONFIRMED", label: "Confirmed" }, { value: "PARTIALLY_INVOICED", label: "Partly invoiced" },
            { value: "INVOICED", label: "Invoiced" }, { value: "CANCELLED", label: "Cancelled" },
          ]} />
        </div>
        <Table>
          <THead><tr><Th>Date</Th><Th>Order</Th><Th>Customer</Th><Th>SR / DSR</Th><Th>Delivery</Th><Th align="right">Lines</Th><Th align="right">Total (৳)</Th><Th>Status</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={8}>No sales orders.</EmptyRow>}
            {rows.map((o) => (
              <tr key={o.id}>
                <Td>{formatDate(dbDateToISO(o.date))}</Td>
                <Td><Link href={`/orders/${o.id}`} className="font-medium text-brand-700 hover:underline">{isDraftOrderNo(o.orderNo) ? "Draft" : o.orderNo}</Link></Td>
                <Td>{o.customer.name}</Td>
                <Td className="text-xs">{o.salesRep?.employee.name ?? "—"}</Td>
                <Td className="text-xs">{o.deliveryDate ? formatDate(dbDateToISO(o.deliveryDate)) : "—"}</Td>
                <Td align="right">{o._count.items}</Td>
                <Td align="right">{formatBDT(o.total.toString(), { symbol: false })}</Td>
                <Td><OrderStatusBadge status={o.status} /></Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/orders" />
      </Card>
    </>
  );
}
