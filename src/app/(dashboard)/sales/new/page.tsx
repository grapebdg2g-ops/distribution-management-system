import { pageAccess } from "@/server/auth/current";
import { repOptions } from "@/server/modules/sr/service";
import { customerOptions } from "@/server/modules/customers/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { todayISO } from "@/lib/dates";
import { SaleForm } from "../sale-form";
import { saleFormSettings } from "../form-settings";

export const metadata = { title: "New invoice" };

export default async function NewSalePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("sales", "CREATE");
  if (!allowed) return <AccessDenied />;
  const sp = await searchParams;
  const [reps, settings, preset] = await Promise.all([repOptions(), saleFormSettings(auth), sp.customerId ? customerOptions(undefined, { ids: [sp.customerId] }) : Promise.resolve([])]);
  const customer = preset[0] ?? null;
  return (
    <>
      <PageHeader title="New invoice" description="Saved as a draft. Review it, then post." />
      <SaleForm reps={reps} settings={settings} initial={{
        date: todayISO(), customer, channel: customer && !customer.isWalkIn ? (customer.defaultTier as "WHOLESALE" | "RETAIL") : "RETAIL",
        salesRepId: "", note: "", invoiceDiscount: "0", deliveryCharge: "0", roundOff: "0", items: [],
      }} />
    </>
  );
}
