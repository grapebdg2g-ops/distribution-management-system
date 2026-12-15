import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { listMovements } from "@/server/modules/stock/service";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { DateRange, FilterSelect, SearchBox } from "@/components/ui/filters";
import { formatBDT, formatNumber } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { MOVEMENT_LABELS } from "../labels";

export const metadata = { title: "Stock movements" };

export default async function MovementsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { allowed } = await pageAccess("stock");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const { rows, total } = await listMovements({ ...q, type: params.type, from: params.from, to: params.to });
  return (
    <>
      <PageHeader title="Stock movements" description="Every stock change, newest first. Movements are permanent; corrections appear as new movements." />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Product name or code" />
          <FilterSelect name="type" label="Type" options={Object.entries(MOVEMENT_LABELS).map(([value, label]) => ({ value, label }))} />
          <DateRange />
        </div>
        <Table>
          <THead><tr><Th>Date</Th><Th>Product</Th><Th>Type</Th><Th>Document</Th><Th align="right">Qty</Th><Th align="right">Unit cost</Th><Th align="right">Value (৳)</Th><Th align="right">Balance qty</Th><Th align="right">Avg after</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={9}>No stock movements match these filters.</EmptyRow>}
            {rows.map((m) => (
              <tr key={m.id}>
                <Td className="whitespace-nowrap">{formatDate(m.movementDate)}</Td>
                <Td><Link href={`/stock/products/${m.productId}`} className="hover:text-brand-700 hover:underline">{m.product.name}</Link> <span className="text-xs text-zinc-500">{m.product.code}</span></Td>
                <Td className="text-xs">{MOVEMENT_LABELS[m.type] ?? m.type}{m.reversalOfId && " (reversal)"}</Td>
                <Td className="text-xs">{m.ref ? (m.ref.href ? <Link href={m.ref.href} className="text-brand-700 hover:underline">{m.ref.no}</Link> : m.ref.no) : m.sourceType}</Td>
                <Td align="right" className={Number(m.qty) < 0 ? "text-red-600" : "text-emerald-700"}>{Number(m.qty) > 0 ? "+" : ""}{formatNumber(m.qty.toString(), 3)} {m.product.unit.shortName}</Td>
                <Td align="right">{formatNumber(m.unitCost.toString(), 4)}</Td>
                <Td align="right">{formatBDT(m.totalCost.toString(), { symbol: false })}</Td>
                <Td align="right">{formatNumber(m.qtyAfter.toString(), 3)}</Td>
                <Td align="right" className="text-zinc-500">{formatNumber(m.avgCostAfter.toString(), 4)}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/stock/movements" />
      </Card>
    </>
  );
}
