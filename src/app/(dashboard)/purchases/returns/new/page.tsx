import { notFound, redirect } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { getPurchase, moneyAccountOptions } from "@/server/modules/purchases/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { dbDateToISO, formatDate } from "@/lib/dates";
import { dec } from "@/lib/money";
import { ReturnForm } from "../return-form";

export const metadata = { title: "New purchase return" };

export default async function NewReturnPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { allowed } = await pageAccess("purchases", "CREATE");
  if (!allowed) return <AccessDenied />;
  const { purchaseId } = await searchParams;
  if (!purchaseId) redirect("/purchases?status=POSTED");
  const p = await getPurchase(purchaseId).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  if (p.status !== "POSTED") redirect(`/purchases/${p.id}`);
  const accounts = await moneyAccountOptions();
  return (
    <>
      <PageHeader title={`Return goods from ${p.purchaseNo}`} description={`${p.supplier.companyName} · purchased ${formatDate(p.date)}. The credit is the supplier’s price after discounts; capitalised extra costs that cannot be recovered are booked as a stock loss.`} />
      <ReturnForm
        purchaseId={p.id} purchaseDate={dbDateToISO(p.date)} accounts={accounts}
        lines={p.items.map((i) => ({
          purchaseItemId: i.id, name: i.product.name, code: i.product.code, unit: i.product.unit.shortName, allowDecimal: i.product.unit.allowDecimal,
          purchased: i.qty.toString(), returnable: dec(i.qty.toString()).minus(dec(i.returnedQty)).toString(),
          netUnit: dec(i.qty.toString()).gt(0) ? dec(i.netValue.toString()).div(dec(i.qty.toString())).toString() : "0",
        }))}
      />
    </>
  );
}
