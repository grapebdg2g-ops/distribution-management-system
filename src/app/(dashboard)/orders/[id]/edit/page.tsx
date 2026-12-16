import { notFound, redirect } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { getOrder, pendingByProduct } from "@/server/modules/sales/orders";
import { repOptions } from "@/server/modules/sr/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { dbDateToISO } from "@/lib/dates";
import { D, dec, qtyStr } from "@/lib/money";
import { SaleForm } from "../../../sales/sale-form";
import { saleFormSettings } from "../../../sales/form-settings";

export const metadata = { title: "Edit sales order" };

export default async function EditOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("orders", "EDIT");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const o = await getOrder(id).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  if (o.status !== "DRAFT") redirect(`/orders/${id}`);
  const [reps, settings, pending] = await Promise.all([repOptions([o.salesRepId]), saleFormSettings(auth), pendingByProduct(o.items.map((i) => i.productId))]);
  const c = o.customer;
  return (
    <>
      <PageHeader title="Edit draft order" />
      <SaleForm mode="order" id={id} reps={reps} settings={settings} initial={{
        date: dbDateToISO(o.date), deliveryDate: o.deliveryDate ? dbDateToISO(o.deliveryDate) : "",
        customer: { id: c.id, code: c.code, name: c.name, businessName: c.businessName, type: c.type, defaultTier: c.defaultTier, isWalkIn: c.isWalkIn, creditLimit: c.creditLimit.toString(), mobile: c.mobile },
        channel: o.channel as "WHOLESALE" | "RETAIL", salesRepId: o.salesRepId ?? "", note: o.note ?? "", invoiceDiscount: "0", deliveryCharge: "0", roundOff: "0",
        items: o.items.map((i) => ({
          productId: i.productId, code: i.product.code, name: i.product.name, unit: i.product.unit.shortName, allowDecimal: i.product.unit.allowDecimal,
          stock: qtyStr(i.product.inventory.reduce((a, x) => a.plus(dec(x.qtyOnHand.toString())), new D(0))), pending: qtyStr(pending.get(i.productId) ?? 0),
          vatRate: "0", qty: i.qty.toString(), listRate: i.listRate.toString(), rate: i.rate.toString(), discount: i.discount.toString(),
        })),
      }} />
    </>
  );
}
