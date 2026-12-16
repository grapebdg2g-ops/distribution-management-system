import { pageAccess } from "@/server/auth/current";
import { prisma } from "@/server/db";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { NewCountForm } from "../count-form";

export const metadata = { title: "New stock count" };

export default async function NewCountPage() {
  const { allowed } = await pageAccess("stock", "CREATE");
  if (!allowed) return <AccessDenied />;
  const cats = await prisma.productCategory.findMany({ where: { status: "ACTIVE" }, select: { id: true, name: true, parent: { select: { name: true } } }, orderBy: { name: "asc" } });
  return (
    <>
      <PageHeader title="New stock count sheet" description="The sheet records the system quantity of each product now. Enter what you count; only the differences are adjusted." />
      <NewCountForm categories={cats.map((c) => ({ id: c.id, name: c.parent ? `${c.parent.name} › ${c.name}` : c.name }))} />
    </>
  );
}
