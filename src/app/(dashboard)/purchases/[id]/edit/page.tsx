import { notFound, redirect } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { supplierOptions } from "@/server/modules/suppliers/service";
import { getPurchase, moneyAccountOptions } from "@/server/modules/purchases/service";
import { getSettings } from "@/server/modules/settings/service";
import { productOptions } from "@/server/modules/catalog/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { PurchaseForm } from "../../purchase-form";
import { dbDateToISO } from "@/lib/dates";

export const metadata = { title: "Edit purchase" };

export default async function EditPurchasePage({ params }: { params: Promise<{ id: string }> }) {
  const { allowed } = await pageAccess("purchases", "EDIT");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const p = await getPurchase(id).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  if (p.status !== "DRAFT") redirect(`/purchases/${id}`);
  const [suppliers, accounts, settings] = await Promise.all([supplierOptions(), moneyAccountOptions(), getSettings()]);
  const stock = new Map((await Promise.all(p.items.map((i) => productOptions(i.product.code, 1)))).flat().map((o) => [o.id, o.stock]));
  return (
    <>
      <PageHeader title="Edit draft purchase" />
      <PurchaseForm
        id={id}
        suppliers={suppliers.map((s) => ({ id: s.id, name: `${s.companyName} (${s.code})` }))}
        accounts={accounts} basis={settings["purchase.landedCostAllocation"]}
        initial={{
          date: dbDateToISO(p.date), supplierId: p.supplierId, supplierInvoiceNo: p.supplierInvoiceNo ?? "", note: p.note ?? "", discount: p.discount.toString(),
          items: p.items.map((i) => ({ productId: i.productId, code: i.product.code, name: i.product.name, unit: i.product.unit.shortName, allowDecimal: i.product.unit.allowDecimal, stock: stock.get(i.productId) ?? "0", qty: i.qty.toString(), rate: i.rate.toString(), discount: i.discount.toString() })),
          costs: p.costs.map((c) => ({ description: c.description, amount: c.amount.toString(), paidFromAccountId: c.paidFromAccountId ?? "" })),
        }}
      />
    </>
  );
}
