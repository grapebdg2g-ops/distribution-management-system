import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listBrands, listCategories, listProducts, listUnits } from "@/server/modules/catalog/service";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, SortTh, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { SearchBox, FilterSelect } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { formatBDT, formatNumber } from "@/lib/money";
import { DeleteRecord, ProductDialog } from "./catalog-dialogs";

export const metadata = { title: "Products" };

export default async function ProductsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("products");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const [{ rows, total }, categories, brands, units] = await Promise.all([
    listProducts({ ...q, categoryId: params.categoryId, brandId: params.brandId, status: params.status, lowStock: params.lowStock }),
    listCategories(), listBrands(), listUnits(),
  ]);
  const cats = categories.map((c) => ({ id: c.id, name: c.name, children: c.children.map((s) => ({ id: s.id, name: s.name })) }));
  const brandOpts = brands.filter((b) => b.status === "ACTIVE").map((b) => ({ id: b.id, name: b.name }));
  const unitOpts = units.filter((u) => u.status === "ACTIVE").map((u) => ({ id: u.id, name: u.name, shortName: u.shortName }));
  const canEdit = can(auth, "products", "EDIT");
  const canDelete = can(auth, "products", "DELETE");
  const canStock = can(auth, "stock", "VIEW");

  return (
    <>
      <PageHeader
        title="Products"
        description="Product master data. Stock and average cost come from the stock ledger and cannot be edited here."
        actions={can(auth, "products", "CREATE") && <ProductDialog categories={cats} brands={brandOpts} units={unitOpts} />}
      />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Search name, code, SKU, barcode" />
          <FilterSelect name="categoryId" label="Category" options={categories.flatMap((c) => [{ value: c.id, label: c.name }, ...c.children.map((s) => ({ value: s.id, label: `${c.name} › ${s.name}` }))])} />
          <FilterSelect name="brandId" label="Brand" options={brands.map((b) => ({ value: b.id, label: b.name }))} />
          <FilterSelect name="status" label="Status" options={[{ value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }]} />
          <FilterSelect name="lowStock" label="Stock" options={[{ value: "1", label: "Low stock only" }]} />
        </div>
        <Table>
          <THead>
            <tr>
              <SortTh label="Code" field="code" params={params} basePath="/products" />
              <SortTh label="Name" field="name" params={params} basePath="/products" />
              <Th>Category</Th>
              <Th>Brand</Th>
              <Th align="right">Purchase</Th>
              <Th align="right">Wholesale</Th>
              <Th align="right">Retail</Th>
              <Th align="right">Stock</Th>
              <Th>Status</Th>
              {(canEdit || canDelete) && <Th align="right">Actions</Th>}
            </tr>
          </THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={10}>No products match these filters.</EmptyRow>}
            {rows.map((p) => (
              <tr key={p.id}>
                <Td className="font-mono text-xs">{p.code}</Td>
                <Td className="font-medium text-zinc-900">
                  {canStock ? <Link href={`/stock/products/${p.id}`} className="hover:text-brand-700 hover:underline">{p.name}</Link> : p.name}
                  {(p.sku || p.barcode) && <div className="text-xs font-normal text-zinc-500">{[p.sku, p.barcode].filter(Boolean).join(" · ")}</div>}
                </Td>
                <Td className="text-xs">{p.category.name}{p.subcategory && <> › {p.subcategory.name}</>}</Td>
                <Td className="text-xs">{p.brand?.name ?? "—"}</Td>
                <Td align="right">{formatBDT(p.purchasePrice.toString(), { symbol: false })}</Td>
                <Td align="right">{formatBDT(p.wholesalePrice.toString(), { symbol: false })}</Td>
                <Td align="right">{formatBDT(p.retailPrice.toString(), { symbol: false })}</Td>
                <Td align="right">
                  <span className={p.isLow ? "font-semibold text-red-600" : ""}>{formatNumber(p.stock, p.unit.allowDecimal ? 3 : 0)}</span> <span className="text-xs text-zinc-500">{p.unit.shortName}</span>
                  {p.isLow && <div><Badge tone="red">low</Badge></div>}
                </Td>
                <Td><Badge tone={p.status === "ACTIVE" ? "green" : "gray"}>{p.status.toLowerCase()}</Badge></Td>
                {(canEdit || canDelete) && (
                  <Td align="right">
                    <div className="flex justify-end">
                      {canEdit && <ProductDialog
                        categories={cats} brands={brandOpts} units={unitOpts} unitLocked={p.avgCost !== "0" || p.stock !== "0"}
                        product={{ id: p.id, code: p.code, sku: p.sku ?? "", barcode: p.barcode ?? "", name: p.name, description: p.description ?? "", categoryId: p.categoryId, subcategoryId: p.subcategoryId ?? "", brandId: p.brandId ?? "", unitId: p.unitId, purchasePrice: p.purchasePrice.toString(), wholesalePrice: p.wholesalePrice.toString(), retailPrice: p.retailPrice.toString(), minStock: p.minStock.toString(), status: p.status }}
                      />}
                      {canDelete && <DeleteRecord path={`/api/v1/products/${p.id}`} name={p.name} what="product" />}
                    </div>
                  </Td>
                )}
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/products" />
      </Card>
    </>
  );
}
