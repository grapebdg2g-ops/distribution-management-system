import { pageAccess } from "@/server/auth/current";
import { repOptions } from "@/server/modules/sr/service";
import { customerOptions } from "@/server/modules/customers/service";
import { orderInvoiceLines } from "@/server/modules/sales/orders";
import { AppError } from "@/server/errors";
import { Alert } from "@/components/ui/alert";
import { dbDateToISO } from "@/lib/dates";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { formatDate, todayISO } from "@/lib/dates";
import { SaleForm } from "../sale-form";
import { saleFormSettings } from "../form-settings";

export const metadata = { title: "New invoice" };

export default async function NewSalePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("sales", "CREATE");
  if (!allowed) return <AccessDenied />;
  const sp = await searchParams;
  const fromOrder = sp.orderId ? await orderInvoiceLines(sp.orderId).catch((e) => (e instanceof AppError ? e.message : Promise.reject(e))) : null;
  if (typeof fromOrder === "string") {
    return (<><PageHeader title="New invoice" /><Alert tone="error">{fromOrder}</Alert></>);
  }
  const customerId = fromOrder ? fromOrder.order.customerId : sp.customerId;
  const [reps, settings, preset] = await Promise.all([
    repOptions(fromOrder?.order.salesRepId ? [fromOrder.order.salesRepId] : undefined), saleFormSettings(auth),
    customerId ? customerOptions(undefined, { ids: [customerId] }) : Promise.resolve([]),
  ]);
  const customer = preset[0] ?? null;
  const o = fromOrder?.order;
  return (
    <>
      <PageHeader title={o ? `New invoice from order ${o.orderNo}` : "New invoice"} description={`Saved as a draft. Review it, then post.${o ? ` Ordered ${formatDate(dbDateToISO(o.date))}.` : ""}`} />
      <SaleForm reps={reps} settings={settings} initial={{
        date: todayISO(), customer,
        channel: o ? (o.channel as "WHOLESALE" | "RETAIL") : customer && !customer.isWalkIn ? (customer.defaultTier as "WHOLESALE" | "RETAIL") : "RETAIL",
        salesRepId: o?.salesRepId ?? "", note: "", invoiceDiscount: "0", deliveryCharge: "0", roundOff: "0",
        order: o ? { id: o.id, orderNo: o.orderNo } : null,
        items: (fromOrder?.lines ?? []).map((l) => ({
          productId: l.productId, code: l.code, name: l.name, unit: l.unit, allowDecimal: l.allowDecimal, stock: l.stock, vatRate: "0",
          qty: l.qty, maxQty: l.qty, listRate: l.listRate, rate: l.rateSetById ? l.rate : l.listRate, discount: l.discount,
        })),
      }} />
    </>
  );
}
