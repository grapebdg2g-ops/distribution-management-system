import { pageAccess } from "@/server/auth/current";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { AdjustmentForm } from "../adjustment-form";

export const metadata = { title: "New stock adjustment" };

export default async function NewAdjustmentPage() {
  const { allowed } = await pageAccess("stock", "CREATE");
  if (!allowed) return <AccessDenied />;
  return (<><PageHeader title="New stock adjustment" description="Record damage, expiry, loss, found stock or count differences." /><AdjustmentForm /></>);
}
