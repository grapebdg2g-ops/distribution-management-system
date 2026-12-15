import { notFound, redirect } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { getSale } from "@/server/modules/sales/service";
import { repOptions } from "@/server/modules/sr/service";
import { getOrder } from "@/server/modules/sales/orders";
import { dec, qtyStr } from "@/lib/money";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Alert } from "@/components/ui/alert";
import { dbDateToISO } from "@/lib/dates";
import { SaleForm } from "../../sale-form";
import { saleFormSettings } from "../../form-settings";

export const metadata = { title: "Edit invoice" };

export default async function EditSalePage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("sales", "EDIT");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const s = await getSale(id).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  if (s.status !== "DRAFT") redirect(`/sales/${id}`);
  const [reps, settings] = await Promise.all([repOptions([s.salesRepId]), saleFormSettings(auth)]);
  const pending = s.approvals.some((a) => a.status === "PENDING");
  const order = s.order ? await getOrder(s.order.id) : null;
  const left = new Map<string, string>();
  for (const l of order?.items ?? []) left.set(l.productId, qtyStr(dec(left.get(l.productId) ?? "0").plus(dec(l.qty.toString())).minus(dec(l.invoicedQty.toString()))));
  const c = s.customer;
  return (
    <>
      <PageHeader title="Edit draft invoice" />
      {pending && <Alert tone="warning" className="mb-4">This draft is waiting for approval. Withdraw the request on the invoice page before editing.</Alert>}
      {s.approvals.some((a) => a.status === "APPROVED") && <Alert tone="info" className="mb-4">Saving changes cancels the approval given for this draft.</Alert>}
      <SaleForm id={id} reps={reps} settings={settings} initial={{
        date: dbDateToISO(s.date),
        customer: { id: c.id, code: c.code, name: c.name, businessName: c.businessName, type: c.type, defaultTier: c.defaultTier, isWalkIn: c.isWalkIn, creditLimit: c.creditLimit.toString(), mobile: c.mobile },
        channel: s.channel as "WHOLESALE" | "RETAIL", salesRepId: s.salesRepId ?? "", note: s.note ?? "",
        invoiceDiscount: s.invoiceDiscount.toString(), deliveryCharge: s.deliveryCharge.toString(), roundOff: s.roundOff.toString(),
        order: s.order ?? null,
        items: s.items.map((i) => ({
          productId: i.productId, code: i.product.code, name: i.product.name, unit: i.product.unit.shortName, allowDecimal: i.product.unit.allowDecimal,
          stock: s.stockOnHand[i.productId] ?? "0", vatRate: i.vatRate.toString(), qty: i.qty.toString(), listRate: i.listRate.toString(), rate: i.rate.toString(), discount: i.discount.toString(),
          ...(order ? { maxQty: left.get(i.productId) ?? "0" } : {}),
        })),
      }} />
    </>
  );
}
