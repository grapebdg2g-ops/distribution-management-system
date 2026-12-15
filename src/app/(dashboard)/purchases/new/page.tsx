import { pageAccess } from "@/server/auth/current";
import { supplierOptions } from "@/server/modules/suppliers/service";
import { moneyAccountOptions } from "@/server/modules/purchases/service";
import { getSettings } from "@/server/modules/settings/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { PurchaseForm } from "../purchase-form";
import { todayISO } from "@/lib/dates";

export const metadata = { title: "New purchase" };

export default async function NewPurchasePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { allowed } = await pageAccess("purchases", "CREATE");
  if (!allowed) return <AccessDenied />;
  const sp = await searchParams;
  const [suppliers, accounts, settings] = await Promise.all([supplierOptions(), moneyAccountOptions(), getSettings()]);
  return (
    <>
      <PageHeader title="New purchase" description="Saved as a draft. Review it, then post to receive the stock." />
      <PurchaseForm
        suppliers={suppliers.map((s) => ({ id: s.id, name: `${s.companyName} (${s.code})` }))}
        accounts={accounts} basis={settings["purchase.landedCostAllocation"]}
        initial={{ date: todayISO(), supplierId: sp.supplierId ?? "", supplierInvoiceNo: "", note: "", discount: "0", items: [], costs: [] }}
      />
    </>
  );
}
