import { pageAccess } from "@/server/auth/current";
import { customerOptions } from "@/server/modules/customers/service";
import { scopeOf } from "@/server/modules/sr/scope";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { FieldCollectionForm } from "../field-collection-form";

export const metadata = { title: "New field collection" };

export default async function NewFieldCollectionPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("field_collections", "CREATE", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const sp = await searchParams;
  const preset = sp.customerId ? await customerOptions(undefined, { ids: [sp.customerId], scope: scopeOf(auth) }) : [];
  return (
    <>
      <PageHeader title="New field collection" description="Cash an SR / DSR collected from a customer. It is saved as pending and posted by another user." />
      <FieldCollectionForm customer={preset[0] ?? null} />
    </>
  );
}
