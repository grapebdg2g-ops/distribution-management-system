import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { warehouseSummary } from "@/server/modules/warehouse/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatBDT, formatNumber } from "@/lib/money";
import { WarehouseForm } from "./warehouse-form";

export const metadata = { title: "Warehouse" };

export default async function WarehousePage() {
  const { auth, allowed } = await pageAccess("stock");
  if (!allowed) return <AccessDenied />;
  const w = await warehouseSummary();
  return (
    <>
      <PageHeader title="Warehouse" description="Single-warehouse operation: all purchases, sales and adjustments use this warehouse." />
      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Products in stock</p><p className="mt-1 text-2xl font-semibold">{w.productsInStock}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Units on hand</p><p className="mt-1 text-2xl font-semibold">{formatNumber(w.totalUnits, 3)}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Stock value</p><p className="mt-1 text-2xl font-semibold">{formatBDT(w.stockValue)}</p></CardBody></Card>
      </div>
      <Card>
        <CardHeader title="Details" />
        <CardBody>
          {can(auth, "stock", "EDIT")
            ? <WarehouseForm initial={{ name: w.name, address: w.address ?? "" }} />
            : <dl className="space-y-2 text-sm"><div><dt className="text-zinc-500">Name</dt><dd>{w.name}</dd></div><div><dt className="text-zinc-500">Address</dt><dd>{w.address ?? "—"}</dd></div></dl>}
        </CardBody>
      </Card>
    </>
  );
}
