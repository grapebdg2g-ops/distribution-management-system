import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listFinancialYears } from "@/server/modules/settings/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { isoToDMY } from "@/lib/dates";
import { CreateFinancialYear, SetCurrentButton } from "./fy-actions";

export const metadata = { title: "Financial years" };

export default async function FinancialYearsPage() {
  const { auth, allowed } = await pageAccess("settings");
  if (!allowed) return <AccessDenied />;
  const fys = await listFinancialYears();
  const canEdit = can(auth, "settings", "EDIT");
  return (
    <>
      <PageHeader
        title="Financial years"
        description="Every posting must fall inside an open financial year. Years cannot overlap. Year-end closing is part of the Accounting phase."
        actions={canEdit && <CreateFinancialYear />}
      />
      <Card>
        <Table>
          <THead><tr><Th>Name</Th><Th>Start</Th><Th>End</Th><Th>Status</Th><Th align="right">Journal entries</Th>{canEdit && <Th align="right"> </Th>}</tr></THead>
          <TBody>
            {fys.length === 0 && <EmptyRow colSpan={6}>No financial years. Create one to start posting.</EmptyRow>}
            {fys.map((f) => (
              <tr key={f.id}>
                <Td className="font-medium text-zinc-900">{f.name}</Td>
                <Td>{isoToDMY(f.startDate)}</Td>
                <Td>{isoToDMY(f.endDate)}</Td>
                <Td><div className="flex gap-1">{f.isCurrent && <Badge tone="brand">current</Badge>}<Badge tone={f.isClosed ? "gray" : "green"}>{f.isClosed ? "closed" : "open"}</Badge></div></Td>
                <Td align="right">{f.entries}</Td>
                {canEdit && <Td align="right">{!f.isCurrent && !f.isClosed && <SetCurrentButton id={f.id} name={f.name} />}</Td>}
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
