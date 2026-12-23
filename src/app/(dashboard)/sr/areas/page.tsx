import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listAreas } from "@/server/modules/sr/areas";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { SearchBox, FilterSelect } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { AreaDialog } from "./area-dialog";

export const metadata = { title: "Areas" };

/** Managed areas (P5-Q3): listed with sr:VIEW, created / changed / activated / deactivated with sr:EDIT (B1). */
export default async function AreasPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("sr");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const { rows, total } = await listAreas({ ...q, status: params.status });
  const canEdit = can(auth, "sr", "EDIT");
  return (
    <>
      <PageHeader title="Areas" description="Areas given to SR / DSRs and customers. An inactive area cannot be given to a new rep or customer; those already in it keep it. Areas are never deleted."
        actions={<div className="flex gap-2">
          <Link href="/sr" className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">SR / DSR list</Link>
          {canEdit && <AreaDialog />}
        </div>} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Search area" />
          <FilterSelect name="status" label="Status" options={[{ value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }]} />
        </div>
        <Table>
          <THead><tr><Th>Area</Th><Th>Description</Th><Th align="right">SR / DSRs</Th><Th align="right">Customers</Th><Th>Status</Th>{canEdit && <Th align="right">Actions</Th>}</tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={6}>No areas yet.</EmptyRow>}
            {rows.map((a) => (
              <tr key={a.id}>
                <Td className="font-medium">{a.name}</Td>
                <Td className="text-xs text-zinc-600">{a.description ?? ""}</Td>
                <Td align="right"><Link href={`/sr?areaId=${a.id}`} className="hover:text-brand-700 hover:underline">{a.reps}</Link></Td>
                <Td align="right"><Link href={`/customers?areaId=${a.id}`} className="hover:text-brand-700 hover:underline">{a.customers}</Link></Td>
                <Td><Badge tone={a.status === "ACTIVE" ? "green" : "gray"}>{a.status.toLowerCase()}</Badge></Td>
                {canEdit && <Td align="right"><div className="flex justify-end gap-1">
                  <AreaDialog area={{ id: a.id, name: a.name, description: a.description ?? "" }} />
                  {a.status === "ACTIVE"
                    ? <ConfirmAction size="sm" variant="ghost" label="Deactivate" title={`Deactivate ${a.name}?`} message="No new SR / DSR or customer can be given this area. Those already in it keep it." path={`/api/v1/areas/${a.id}/deactivate`} danger />
                    : <ConfirmAction size="sm" variant="ghost" label="Activate" title={`Activate ${a.name}?`} message="The area can be given to reps and customers again." path={`/api/v1/areas/${a.id}/activate`} />}
                </div></Td>}
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/sr/areas" />
      </Card>
    </>
  );
}
