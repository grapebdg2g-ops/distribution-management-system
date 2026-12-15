import { pageAccess } from "@/server/auth/current";
import { moneyAccountOptions } from "@/server/modules/purchases/service";
import { repOptions } from "@/server/modules/sr/service";
import { customerOptions } from "@/server/modules/customers/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { CollectionForm } from "../collection-form";

export const metadata = { title: "New collection" };

export default async function NewCollectionPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { allowed } = await pageAccess("sales", "POST");
  if (!allowed) return <AccessDenied />;
  const sp = await searchParams;
  const [accounts, reps, preset] = await Promise.all([moneyAccountOptions(), repOptions(), sp.customerId ? customerOptions(undefined, { ids: [sp.customerId] }) : Promise.resolve([])]);
  return (
    <>
      <PageHeader title="New collection" description="Posted at once: Dr the money account, Cr the customer's account." />
      <CollectionForm accounts={accounts} reps={reps} customer={preset[0] ?? null} preselect={sp.saleId} />
    </>
  );
}
