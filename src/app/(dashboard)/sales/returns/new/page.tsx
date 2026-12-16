import { notFound, redirect } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { returnableLines } from "@/server/modules/sales/returns";
import { moneyAccountOptions } from "@/server/modules/purchases/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Alert } from "@/components/ui/alert";
import { formatDate } from "@/lib/dates";
import { SalesReturnForm } from "../return-form";

export const metadata = { title: "New sales return" };

export default async function NewSalesReturnPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { allowed } = await pageAccess("sales", "CREATE");
  if (!allowed) return <AccessDenied />;
  const { saleId } = await searchParams;
  if (!saleId) redirect("/sales?status=POSTED");
  const data = await returnableLines(saleId).catch((e) => {
    if (e instanceof AppError && e.code === "VALIDATION_ERROR") notFound();
    if (e instanceof AppError) return null;
    throw e;
  });
  if (!data) redirect(`/sales/${saleId}`);
  const accounts = await moneyAccountOptions();
  const { sale } = data;
  return (
    <>
      <PageHeader title={`Return goods from ${sale.invoiceNo}`} description={`${sale.customer.name} · sold ${formatDate(sale.date)}. The credit is the price the customer paid after discounts, including the line's share of any invoice discount.`} />
      {sale.hasVat
        ? <Alert tone="error">This invoice carries VAT. Returns of VAT invoices need a VAT credit note, which is not available yet.</Alert>
        : <SalesReturnForm saleId={sale.id} saleDate={sale.date} walkIn={sale.customer.isWalkIn} accounts={accounts} lines={data.lines} settlement={data.settlement} />}
    </>
  );
}
