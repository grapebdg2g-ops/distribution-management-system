import { pageAccess } from "@/server/auth/current";
import { repOptions } from "@/server/modules/sr/service";
import { customerOptions } from "@/server/modules/customers/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { todayISO } from "@/lib/dates";
import { SaleForm } from "../../sales/sale-form";
import { saleFormSettings } from "../../sales/form-settings";

export const metadata = { title: "New sales order" };

export default async function NewOrderPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("orders", "CREATE");
  if (!allowed) return <AccessDenied />;
  const sp = await searchParams;
  const [reps, settings, preset] = await Promise.all([repOptions(), saleFormSettings(auth), sp.customerId ? customerOptions(undefined, { ids: [sp.customerId] }) : Promise.resolve([])]);
  const customer = preset[0] ?? null;
  return (
    <>
      <PageHeader title="New sales order" description="Saved as a draft. Confirm it to give it a number; then invoices can be made from it." />
      <SaleForm mode="order" reps={reps} settings={settings} initial={{
        date: todayISO(), customer, channel: customer && !customer.isWalkIn ? (customer.defaultTier as "WHOLESALE" | "RETAIL") : "RETAIL",
        salesRepId: "", note: "", deliveryDate: "", invoiceDiscount: "0", deliveryCharge: "0", roundOff: "0", items: [],
      }} />
    </>
  );
}
