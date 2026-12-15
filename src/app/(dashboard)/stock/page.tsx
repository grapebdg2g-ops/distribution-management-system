import Link from "next/link";
import { Download } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listStock, valuationCheck } from "@/server/modules/stock/service";
import { listBrands, listCategories } from "@/server/modules/catalog/service";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, SortTh, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { FilterSelect, SearchBox } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { formatBDT, formatNumber } from "@/lib/money";
import { formatDate, isValidISODate } from "@/lib/dates";
import { AsOfDate } from "./as-of";

export const metadata = { title: "Stock" };

export default async function StockPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("stock");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const asOf = params.asOf && isValidISODate(params.asOf) ? params.asOf : undefined;
  const filter = { ...q, sort: q.sort ?? "name", dir: q.sort ? q.dir : ("asc" as const), categoryId: params.categoryId, brandId: params.brandId, state: params.state, asOf };
  const [{ rows, total, totals }, categories, brands, check] = await Promise.all([listStock(filter), listCategories(), listBrands(), valuationCheck(asOf)]);
  const exportQs = new URLSearchParams(Object.entries({ search: params.search, categoryId: params.categoryId, brandId: params.brandId, state: params.state, asOf }).filter(([, v]) => v) as [string, string][]);
  return (
    <>
      <PageHeader
        title="Stock & valuation"
        description="Quantities and values come from the stock ledger, valued at weighted average cost."
        actions={can(auth, "stock", "EXPORT") && <a href={`/api/v1/stock/export?${exportQs}`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"><Download className="h-4 w-4" />Export CSV</a>}
      />
      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Stock value{asOf ? ` on ${formatDate(asOf)}` : ""}</p><p className="mt-1 text-2xl font-semibold text-zinc-900">{formatBDT(totals.value)}</p><p className="text-xs text-zinc-500">{total} product(s) in this view</p></CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Units on hand</p><p className="mt-1 text-2xl font-semibold text-zinc-900">{formatNumber(totals.qty, 3)}</p></CardBody></Card>
        <Card><CardBody>
          <p className="text-xs uppercase text-zinc-500">Books check (all products)</p>
          {check.matches
            ? <p className="mt-1 text-sm text-emerald-700">Stock ledger {formatBDT(check.stockLedger)} = Inventory account {formatBDT(check.generalLedger)}</p>
            : <Alert tone="error" className="mt-1">Stock ledger {formatBDT(check.stockLedger)} ≠ Inventory account {formatBDT(check.generalLedger)}. Run the ledger check.</Alert>}
        </CardBody></Card>
      </div>
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Search name, code, SKU, barcode" />
          <FilterSelect name="categoryId" label="Category" options={categories.flatMap((c) => [{ value: c.id, label: c.name }, ...c.children.map((s) => ({ value: s.id, label: `${c.name} › ${s.name}` }))])} />
          <FilterSelect name="brandId" label="Brand" options={brands.map((b) => ({ value: b.id, label: b.name }))} />
          <FilterSelect name="state" label="Stock" options={[{ value: "in", label: "In stock" }, { value: "low", label: "Low stock" }, { value: "out", label: "Out of stock" }, { value: "moved", label: "Has movements" }]} />
          <AsOfDate />
        </div>
        <Table>
          <THead><tr>
            <SortTh label="Code" field="code" params={params} basePath="/stock" />
            <SortTh label="Product" field="name" params={params} basePath="/stock" />
            <Th>Category</Th>
            <SortTh label="Quantity" field="qty" params={params} basePath="/stock" align="right" />
            <Th align="right">Avg cost (৳)</Th>
            <SortTh label="Value (৳)" field="value" params={params} basePath="/stock" align="right" />
            <Th align="right">Min</Th><Th>Last movement</Th>
          </tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={8}>No products match these filters.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="font-mono text-xs">{r.code}</Td>
                <Td><Link href={`/stock/products/${r.id}`} className="font-medium text-zinc-900 hover:text-brand-700 hover:underline">{r.name}</Link>{r.brand && <span className="ml-1 text-xs text-zinc-500">{r.brand}</span>}</Td>
                <Td className="text-xs">{r.category}</Td>
                <Td align="right"><span className={r.isLow ? "font-semibold text-red-600" : ""}>{formatNumber(r.qty, 3)}</span> <span className="text-xs text-zinc-500">{r.unit}</span>{r.isLow && <> <Badge tone="red">low</Badge></>}</Td>
                <Td align="right">{formatNumber(r.avgCost, 4)}</Td>
                <Td align="right">{formatBDT(r.value, { symbol: false })}</Td>
                <Td align="right" className="text-xs text-zinc-500">{Number(r.minStock) ? formatNumber(r.minStock, 3) : "—"}</Td>
                <Td className="text-xs">{r.lastMovement ? formatDate(r.lastMovement) : "—"}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/stock" />
      </Card>
    </>
  );
}
