import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody } from "@/components/ui/card";
import { EmployeeForm } from "../employee-form";

export const metadata = { title: "New employee" };

export default async function NewEmployeePage() {
  const { auth, allowed } = await pageAccess("staff");
  if (!allowed || !can(auth, "staff", "CREATE")) return <AccessDenied />;
  return (
    <>
      <PageHeader title="New employee" description="SR / DSR employees are created on the SR / DSR page." />
      <Card><CardBody><EmployeeForm /></CardBody></Card>
    </>
  );
}
