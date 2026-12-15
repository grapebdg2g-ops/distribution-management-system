import { notFound, redirect } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { getAdjustment } from "@/server/modules/stock/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { dbDateToISO } from "@/lib/dates";
import type { AdjustmentReasonKey } from "@/lib/validation/stock";
import { AdjustmentForm } from "../../adjustment-form";

export const metadata = { title: "Edit stock adjustment" };

export default async function EditAdjustmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { allowed } = await pageAccess("stock", "CREATE");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const a = await getAdjustment(id).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  if (a.status !== "DRAFT") redirect(`/stock/adjustments/${id}`);
  return (
    <>
      <PageHeader title="Edit draft adjustment" description={a.pending ? "Saving withdraws the pending approval request; submit it again afterwards." : undefined} />
      <AdjustmentForm id={id} initial={{
        date: dbDateToISO(a.date), reason: a.reason as AdjustmentReasonKey, note: a.note ?? "",
        items: a.items.map((i) => ({
          productId: i.productId, code: i.product.code, name: i.product.name, unit: i.product.unit.shortName,
          stock: i.product.inventory.reduce((s, x) => s + Number(x.qtyOnHand), 0).toString(), avgCost: i.product.inventory[0]?.avgCost.toString() ?? "0",
          direction: i.qty.gt(0) ? "IN" : "OUT", qty: i.qty.abs().toString(), unitCost: i.unitCost?.toString() ?? "", note: i.note ?? "",
        })),
      }} />
    </>
  );
}
