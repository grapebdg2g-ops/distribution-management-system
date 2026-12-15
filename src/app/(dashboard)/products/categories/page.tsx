import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listCategories } from "@/server/modules/catalog/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { DeleteRecord, MasterDialog } from "../catalog-dialogs";

export const metadata = { title: "Product categories" };

const FIELDS = [
  { key: "name", label: "Name", required: true },
  { key: "parentId", label: "Parent category", type: "parent" as const, hint: "Choose a main category to make this a subcategory" },
  { key: "status", label: "Status", type: "status" as const },
];

export default async function CategoriesPage() {
  const { auth, allowed } = await pageAccess("products");
  if (!allowed) return <AccessDenied />;
  const tree = await listCategories();
  const parents = tree.map((c) => ({ id: c.id, name: c.name }));
  const canEdit = can(auth, "products", "EDIT");
  const canDelete = can(auth, "products", "DELETE");
  const rows = tree.flatMap((c) => [{ ...c, level: 0 }, ...c.children.map((s) => ({ ...s, children: [], level: 1 }))]);
  return (
    <>
      <PageHeader title="Product categories" description="Two levels: main categories and their subcategories."
        actions={can(auth, "products", "CREATE") && <MasterDialog resource="categories" noun="category" fields={FIELDS} parents={parents} />} />
      <Card>
        <Table>
          <THead><tr><Th>Name</Th><Th>Level</Th><Th align="right">Products</Th><Th>Status</Th>{(canEdit || canDelete) && <Th align="right">Actions</Th>}</tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={5}>No categories yet. Create one or import them from a spreadsheet.</EmptyRow>}
            {rows.map((c) => (
              <tr key={c.id}>
                <Td className={c.level ? "pl-10 text-zinc-700" : "font-medium text-zinc-900"}>{c.level ? "↳ " : ""}{c.name}</Td>
                <Td className="text-xs text-zinc-500">{c.level ? "Subcategory" : `Category${c._count.children ? ` · ${c._count.children} sub` : ""}`}</Td>
                <Td align="right">{c._count.products + c._count.subProducts}</Td>
                <Td><Badge tone={c.status === "ACTIVE" ? "green" : "gray"}>{c.status.toLowerCase()}</Badge></Td>
                {(canEdit || canDelete) && (
                  <Td align="right"><div className="flex justify-end">
                    {canEdit && <MasterDialog resource="categories" noun="category" fields={FIELDS} parents={parents} record={{ id: c.id, name: c.name, parentId: c.parentId ?? "", status: c.status }} />}
                    {canDelete && <DeleteRecord path={`/api/v1/categories/${c.id}`} name={c.name} what="category" />}
                  </div></Td>
                )}
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
