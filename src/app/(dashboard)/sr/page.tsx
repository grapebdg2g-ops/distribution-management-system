import { Download } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listReps } from "@/server/modules/sr/service";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, SortTh, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { SearchBox, FilterSelect } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/dates";
import { PrintButton } from "../purchases/purchase-actions";
import { RepDialog } from "./rep-dialog";

export const metadata = { title: "SR & DSR" };

export default async function SrPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("sr");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const { rows, total } = await listReps({ ...q, status: params.status, type: params.type });
  const canEdit = can(auth, "sr", "EDIT");
  const exportQs = new URLSearchParams({ format: "csv" }).toString();
  return (
    <>
      <PageHeader title="SR & DSR" description="Sales and delivery representatives who can be named on orders, invoices and collections. Commission, targets and field cash come in Phase 5."
        actions={<div className="flex gap-2 print:hidden">
          {can(auth, "sr", "EXPORT") && <a href={`/api/v1/sr/export?${exportQs}`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"><Download className="h-4 w-4" />CSV</a>}
          {can(auth, "sr", "PRINT") && <PrintButton />}
          {can(auth, "sr", "CREATE") && <RepDialog />}
        </div>} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3 print:hidden">
          <SearchBox placeholder="Search name, code, mobile" />
          <FilterSelect name="type" label="Type" options={[{ value: "SR", label: "SR" }, { value: "DSR", label: "DSR" }]} />
          <FilterSelect name="status" label="Status" options={[{ value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }]} />
        </div>
        <Table>
          <THead><tr>
            <SortTh label="Code" field="code" params={params} basePath="/sr" />
            <SortTh label="Name" field="name" params={params} basePath="/sr" />
            <SortTh label="Type" field="type" params={params} basePath="/sr" />
            <Th>Mobile</Th><Th>Since</Th><Th>Status</Th>{canEdit && <Th align="right" className="print:hidden">Actions</Th>}
          </tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={7}>No SR or DSR yet.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="font-mono text-xs">{r.code}</Td>
                <Td className="font-medium">{r.name}</Td>
                <Td><Badge tone={r.type === "SR" ? "brand" : "blue"}>{r.type}</Badge></Td>
                <Td className="text-xs">{r.mobile}</Td>
                <Td className="text-xs">{formatDate(r.createdAt)}</Td>
                <Td><Badge tone={r.status === "ACTIVE" ? "green" : "gray"}>{r.status.toLowerCase()}</Badge></Td>
                {canEdit && <Td align="right" className="print:hidden"><RepDialog rep={{ id: r.id, code: r.code, name: r.name, type: r.type, mobile: r.mobile, status: r.status }} /></Td>}
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/sr" />
      </Card>
    </>
  );
}
