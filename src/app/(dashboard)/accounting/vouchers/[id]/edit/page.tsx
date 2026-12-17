import { notFound, redirect } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { AppError } from "@/server/errors";
import { getVoucher, voucherFormOptions } from "@/server/modules/accounting/vouchers";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { dbDateToISO } from "@/lib/dates";
import { VoucherForm } from "../../voucher-form";

export const metadata = { title: "Edit voucher" };

export default async function EditVoucherPage({ params }: { params: Promise<{ id: string }> }) {
  const { allowed } = await pageAccess("accounting", "EDIT");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const v = await getVoucher(id).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  if (v.status !== "DRAFT") redirect(`/accounting/vouchers/${id}`);
  const o = await voucherFormOptions(v.lines.map((l) => l.accountId));
  const z = (s: string) => (s === "0.00" ? "" : s);
  return (
    <>
      <PageHeader title="Edit draft voucher" />
      <VoucherForm id={id} accounts={o.accounts} customers={o.customers} suppliers={o.suppliers}
        initial={{
          type: v.type, date: dbDateToISO(v.date), narration: v.narration, reference: v.reference ?? "",
          lines: v.lines.map((l) => ({ accountId: l.accountId, debit: z(l.debit), credit: z(l.credit), customerId: l.customerId ?? "", supplierId: l.supplierId ?? "", memo: l.memo ?? "" })),
        }} />
    </>
  );
}
