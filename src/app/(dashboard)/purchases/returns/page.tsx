import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { listPurchaseReturns } from "@/server/modules/purchases/returns";
import { isDraftNo } from "@/server/modules/purchases/service";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { FilterSelect, SearchBox } from "@/components/ui/filters";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { StatusBadge } from "../badges";

export const metadata = { title: "Purchase returns" };

export default async function ReturnsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { allowed } = await pageAccess("purchases");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const { rows, total } = await listPurchaseReturns({ ...q, status: params.status });
  return (
    <>
      <PageHeader title="Purchase returns" description="Goods sent back to suppliers. Start a return from the purchase it belongs to." />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Return no., purchase no., supplier" />
          <FilterSelect name="status" label="Status" options={[{ value: "DRAFT", label: "Draft" }, { value: "POSTED", label: "Posted" }]} />
        </div>
        <Table>
          <THead><tr><Th>Date</Th><Th>Return</Th><Th>Purchase</Th><Th>Supplier</Th><Th>Settlement</Th><Th align="right">Credit (৳)</Th><Th>Status</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={7}>No purchase returns.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td>{formatDate(r.date)}</Td>
                <Td><Link href={`/purchases/returns/${r.id}`} className="font-medium text-brand-700 hover:underline">{isDraftNo(r.returnNo) ? "Draft" : r.returnNo}</Link></Td>
                <Td className="text-xs">{r.purchase?.purchaseNo}</Td>
                <Td>{r.supplier.companyName}</Td>
                <Td className="text-xs">{r.refundAccountId ? "Refund" : "Account credit"}</Td>
                <Td align="right">{formatBDT(r.total.toString(), { symbol: false })}</Td>
                <Td><StatusBadge status={r.status} /></Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/purchases/returns" />
      </Card>
    </>
  );
}
