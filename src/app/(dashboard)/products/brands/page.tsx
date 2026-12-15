import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listBrands } from "@/server/modules/catalog/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { DeleteRecord, MasterDialog } from "../catalog-dialogs";

export const metadata = { title: "Brands" };
const FIELDS = [{ key: "name", label: "Name", required: true }, { key: "status", label: "Status", type: "status" as const }];

export default async function BrandsPage() {
  const { auth, allowed } = await pageAccess("products");
  if (!allowed) return <AccessDenied />;
  const rows = await listBrands();
  const canEdit = can(auth, "products", "EDIT");
  const canDelete = can(auth, "products", "DELETE");
  return (
    <>
      <PageHeader title="Brands" actions={can(auth, "products", "CREATE") && <MasterDialog resource="brands" noun="brand" fields={FIELDS} />} />
      <Card>
        <Table>
          <THead><tr><Th>Name</Th><Th align="right">Products</Th><Th>Status</Th>{(canEdit || canDelete) && <Th align="right">Actions</Th>}</tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={4}>No brands yet.</EmptyRow>}
            {rows.map((b) => (
              <tr key={b.id}>
                <Td className="font-medium text-zinc-900">{b.name}</Td>
                <Td align="right">{b._count.products}</Td>
                <Td><Badge tone={b.status === "ACTIVE" ? "green" : "gray"}>{b.status.toLowerCase()}</Badge></Td>
                {(canEdit || canDelete) && <Td align="right"><div className="flex justify-end">
                  {canEdit && <MasterDialog resource="brands" noun="brand" fields={FIELDS} record={{ id: b.id, name: b.name, status: b.status }} />}
                  {canDelete && <DeleteRecord path={`/api/v1/brands/${b.id}`} name={b.name} what="brand" />}
                </div></Td>}
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
