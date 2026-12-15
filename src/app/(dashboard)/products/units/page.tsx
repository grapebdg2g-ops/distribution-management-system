import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listUnits } from "@/server/modules/catalog/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { DeleteRecord, MasterDialog } from "../catalog-dialogs";

export const metadata = { title: "Units" };
const FIELDS = [
  { key: "name", label: "Name", required: true, hint: "e.g. Piece, Carton, Kilogram" },
  { key: "shortName", label: "Short name", required: true, hint: "e.g. pcs, ctn, kg" },
  { key: "allowDecimal", label: "Allow decimal quantities (e.g. 1.5 kg)", type: "checkbox" as const },
  { key: "status", label: "Status", type: "status" as const },
];

export default async function UnitsPage() {
  const { auth, allowed } = await pageAccess("products");
  if (!allowed) return <AccessDenied />;
  const rows = await listUnits();
  const canEdit = can(auth, "products", "EDIT");
  const canDelete = can(auth, "products", "DELETE");
  return (
    <>
      <PageHeader title="Units" description="Units of measure. Whole-number units reject fractional quantities everywhere."
        actions={can(auth, "products", "CREATE") && <MasterDialog resource="units" noun="unit" fields={FIELDS} />} />
      <Card>
        <Table>
          <THead><tr><Th>Name</Th><Th>Short</Th><Th>Quantities</Th><Th align="right">Products</Th><Th>Status</Th>{(canEdit || canDelete) && <Th align="right">Actions</Th>}</tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={6}>No units yet.</EmptyRow>}
            {rows.map((u) => (
              <tr key={u.id}>
                <Td className="font-medium text-zinc-900">{u.name}</Td>
                <Td>{u.shortName}</Td>
                <Td className="text-xs">{u.allowDecimal ? "Decimals allowed" : "Whole numbers"}</Td>
                <Td align="right">{u._count.products}</Td>
                <Td><Badge tone={u.status === "ACTIVE" ? "green" : "gray"}>{u.status.toLowerCase()}</Badge></Td>
                {(canEdit || canDelete) && <Td align="right"><div className="flex justify-end">
                  {canEdit && <MasterDialog resource="units" noun="unit" fields={FIELDS} record={{ id: u.id, name: u.name, shortName: u.shortName, allowDecimal: u.allowDecimal, status: u.status }} />}
                  {canDelete && <DeleteRecord path={`/api/v1/units/${u.id}`} name={u.name} what="unit" />}
                </div></Td>}
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
