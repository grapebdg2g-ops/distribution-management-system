import { settlementText } from "@/lib/sales-calc";
import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { listSalesReturns } from "@/server/modules/sales/returns";
import { isDraftNo } from "@/server/modules/sales/service";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { FilterSelect, SearchBox } from "@/components/ui/filters";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { StatusBadge } from "../badges";

export const metadata = { title: "Sales returns" };

export default async function SalesReturnsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { allowed } = await pageAccess("sales");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const { rows, total } = await listSalesReturns({ ...q, status: params.status });
  return (
    <>
      <PageHeader title="Sales returns" description="Goods customers brought back. Start a return from the posted invoice it belongs to." />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Return no., invoice no., customer" />
          <FilterSelect name="status" label="Status" options={[{ value: "DRAFT", label: "Draft" }, { value: "POSTED", label: "Posted" }]} />
        </div>
        <Table>
          <THead><tr><Th>Date</Th><Th>Return</Th><Th>Invoice</Th><Th>Customer</Th><Th>Goods</Th><Th>Settlement</Th><Th align="right">Credit (৳)</Th><Th>Status</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={8}>No sales returns.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td>{formatDate(r.date)}</Td>
                <Td><Link href={`/sales/returns/${r.id}`} className="font-medium text-brand-700 hover:underline">{isDraftNo(r.returnNo) ? "Draft" : r.returnNo}</Link></Td>
                <Td className="text-xs">{r.sale ? <Link href={`/sales/${r.sale.id}`} className="hover:underline">{r.sale.invoiceNo}</Link> : "—"}</Td>
                <Td>{r.customer.name}</Td>
                <Td className="text-xs">{r.restock ? "Back to stock" : "Damaged"}</Td>
                <Td className="text-xs">{r.status === "POSTED" ? settlementText({ refunded: r.refundAmount.toString(), credited: r.total.minus(r.refundAmount).minus(r.roundOffAmount).toString(), roundOff: r.roundOffAmount.toString() }, (x) => formatBDT(x, { symbol: false })) : r.refundAccountId ? "Refund of any rest" : "Account credit"}</Td>
                <Td align="right">{formatBDT(r.total.toString(), { symbol: false })}</Td>
                <Td><StatusBadge status={r.status} /></Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/sales/returns" />
      </Card>
    </>
  );
}
