import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listEmployees } from "@/server/modules/staff/service";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, SortTh, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { SearchBox, FilterSelect } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/dates";

export const metadata = { title: "Staff" };

/** Employee profiles (staff:VIEW). No NID and no salary data on this page (S13, B2). */
export default async function StaffPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("staff");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const { rows, total } = await listEmployees({ ...q, status: params.status, kind: params.kind });
  return (
    <>
      <PageHeader title="Staff" description="Employee profiles. An employee is never deleted: making one inactive needs the exit date."
        actions={<div className="flex gap-2">
          {can(auth, "staff", "EXPORT") && <a href={`/api/v1/employees/export?${new URLSearchParams(Object.entries({ search: params.search, status: params.status, kind: params.kind }).filter(([, v]) => v) as [string, string][])}`} className="inline-flex h-10 items-center rounded-lg px-4 text-sm font-medium text-zinc-700 ring-1 ring-zinc-200 hover:bg-zinc-50">Export CSV</a>}
          {can(auth, "staff", "CREATE") && <Link href="/staff/new" className="inline-flex h-10 items-center rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700">New employee</Link>}
        </div>} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Search code, name, mobile, designation, department" />
          <FilterSelect name="status" label="Status" options={[{ value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }]} />
          <FilterSelect name="kind" label="Kind" options={[{ value: "REP", label: "SR / DSR" }, { value: "OTHER", label: "Other staff" }]} />
        </div>
        <Table>
          <THead><tr>
            <SortTh label="Code" field="code" params={params} basePath="/staff" />
            <SortTh label="Name" field="name" params={params} basePath="/staff" />
            <Th>Designation</Th>
            <SortTh label="Department" field="department" params={params} basePath="/staff" />
            <Th>Mobile</Th>
            <SortTh label="Joined" field="joinDate" params={params} basePath="/staff" />
            <SortTh label="Exit" field="exitDate" params={params} basePath="/staff" />
            <Th>Status</Th><Th>Login</Th><Th>SR / DSR</Th>
          </tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={10}>No employees match these filters.</EmptyRow>}
            {rows.map((e) => (
              <tr key={e.id}>
                <Td className="font-mono text-xs">{e.code}</Td>
                <Td className="font-medium"><Link href={`/staff/${e.id}`} className="text-zinc-900 hover:text-brand-700 hover:underline">{e.name}</Link></Td>
                <Td>{e.designation ?? ""}</Td>
                <Td>{e.department ?? ""}</Td>
                <Td className="text-xs">{e.mobile ?? ""}</Td>
                <Td className="text-xs">{e.joinDate ? formatDate(e.joinDate) : ""}</Td>
                <Td className="text-xs">{e.exitDate ? formatDate(e.exitDate) : ""}</Td>
                <Td><Badge tone={e.status === "ACTIVE" ? "green" : "gray"}>{e.status.toLowerCase()}</Badge></Td>
                <Td className="text-xs">{e.user ? e.user.username : ""}</Td>
                <Td className="text-xs">{e.rep ? <Link href={`/sr/${e.rep.id}`} className="text-brand-700 hover:underline">{e.rep.code} ({e.rep.type})</Link> : ""}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/staff" />
      </Card>
    </>
  );
}
