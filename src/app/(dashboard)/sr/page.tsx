import { Download } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import Link from "next/link";
import { listReps } from "@/server/modules/sr/service";
import { areaChoices } from "@/server/modules/sr/areas";
import { scopeOf } from "@/server/modules/sr/scope";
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
  const { auth, allowed } = await pageAccess("sr", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const scope = scopeOf(auth); // P5-Q5: a self-service account sees only its own rep
  const [{ rows, total }, areas] = await Promise.all([listReps({ ...q, status: params.status, type: params.type, areaId: params.areaId }, scope), areaChoices()]);
  const canEdit = can(auth, "sr", "EDIT") && !scope;
  const exportQs = new URLSearchParams({ format: "csv" }).toString();
  return (
    <>
      <PageHeader title="SR & DSR" description="Sales and delivery representatives. Each customer has at most one assigned SR / DSR, who is taken automatically on its invoices when they are posted."
        actions={<div className="flex gap-2 print:hidden">
          {!scope && can(auth, "sr", "EXPORT") && <a href={`/api/v1/sr/export?${exportQs}`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"><Download className="h-4 w-4" />CSV</a>}
          {can(auth, "sr", "PRINT") && <PrintButton />}
          {canEdit && <Link href="/sr/areas" className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">Areas</Link>}
          {!scope && can(auth, "sr", "CREATE") && <RepDialog />}
        </div>} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3 print:hidden">
          <SearchBox placeholder="Search name, code, mobile" />
          <FilterSelect name="type" label="Type" options={[{ value: "SR", label: "SR" }, { value: "DSR", label: "DSR" }]} />
          <FilterSelect name="areaId" label="Area" options={areas.map((a) => ({ value: a.id, label: a.name }))} />
          <FilterSelect name="status" label="Status" options={[{ value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }]} />
        </div>
        <Table>
          <THead><tr>
            <SortTh label="Code" field="code" params={params} basePath="/sr" />
            <SortTh label="Name" field="name" params={params} basePath="/sr" />
            <SortTh label="Type" field="type" params={params} basePath="/sr" />
            <Th>Mobile</Th><Th>Area</Th><Th>Supervisor</Th><Th align="right">Customers</Th><Th>Login</Th><Th>Since</Th><Th>Status</Th>{canEdit && <Th align="right" className="print:hidden">Actions</Th>}
          </tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={11}>No SR or DSR yet.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="font-mono text-xs">{r.code}</Td>
                <Td className="font-medium"><Link href={`/sr/${r.id}`} className="text-zinc-900 hover:text-brand-700 hover:underline">{r.name}</Link></Td>
                <Td><Badge tone={r.type === "SR" ? "brand" : "blue"}>{r.type}</Badge></Td>
                <Td className="text-xs">{r.mobile}</Td>
                <Td className="text-xs">{r.areaName ?? ""}</Td>
                <Td className="text-xs">{r.supervisorName ?? ""}</Td>
                <Td align="right">{r.customers}</Td>
                <Td className="text-xs">{r.user ? r.user.username : ""}</Td>
                <Td className="text-xs">{formatDate(r.createdAt)}</Td>
                <Td><Badge tone={r.status === "ACTIVE" ? "green" : "gray"}>{r.status.toLowerCase()}</Badge></Td>
                {canEdit && <Td align="right" className="print:hidden"><RepDialog rep={{ id: r.id, code: r.code, name: r.name, type: r.type, mobile: r.mobile, status: r.status, areaId: r.areaId ?? "", supervisorId: r.supervisorId ?? "", exitDate: r.exitDate ?? "" }} /></Td>}
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/sr" />
      </Card>
    </>
  );
}
