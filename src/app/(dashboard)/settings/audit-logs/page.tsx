import { pageAccess } from "@/server/auth/current";
import { listAuditLogs, auditFilterOptions } from "@/server/modules/audit/queries";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, SortTh, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { SearchBox, FilterSelect, DateRange } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/dates";

export const metadata = { title: "Audit logs" };

export default async function AuditLogsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("audit");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const [{ rows, total }, opts] = await Promise.all([
    listAuditLogs(auth, { ...q, entity: params.entity, action: params.action, from: params.from, to: params.to }),
    auditFilterOptions(),
  ]);
  return (
    <>
      <PageHeader title="Audit logs" description="Append-only record of every create, update, posting, reversal, approval and settings change. Entries cannot be edited or deleted." />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Search user, record id, entity" />
          <FilterSelect name="entity" label="Entity" options={opts.entities.map((e) => ({ value: e, label: e }))} />
          <FilterSelect name="action" label="Action" options={opts.actions.map((a) => ({ value: a, label: a }))} />
          <DateRange />
        </div>
        <Table>
          <THead><tr><SortTh label="When" field="createdAt" params={params} basePath="/settings/audit-logs" /><Th>User</Th><Th>Action</Th><Th>Entity</Th><Th>Details</Th><Th>IP</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={6}>No audit entries for these filters.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id} className="align-top">
                <Td className="whitespace-nowrap text-xs">{formatDateTime(r.createdAt)}</Td>
                <Td className="text-xs">{r.user ? <>{r.user.fullName}<span className="block text-zinc-500">{r.user.username}</span></> : "System"}</Td>
                <Td><Badge tone={r.action.includes("DELETE") || r.action.includes("REVERSE") ? "red" : r.action.includes("CREATE") ? "green" : "brand"}>{r.action}</Badge></Td>
                <Td className="text-xs">{r.entity}{r.entityId && <span className="block font-mono text-[11px] text-zinc-500">{r.entityId}</span>}</Td>
                <Td className="text-xs">
                  {(r.before || r.after) ? (
                    <details>
                      <summary className="cursor-pointer text-brand-700">View changes</summary>
                      <div className="mt-2 grid max-w-xl gap-2 md:grid-cols-2">
                        {r.before != null && <pre className="overflow-x-auto rounded bg-red-50 p-2 text-[11px] text-red-900">{typeof r.before === "string" ? r.before : JSON.stringify(r.before, null, 2)}</pre>}
                        {r.after != null && <pre className="overflow-x-auto rounded bg-emerald-50 p-2 text-[11px] text-emerald-900">{typeof r.after === "string" ? r.after : JSON.stringify(r.after, null, 2)}</pre>}
                      </div>
                    </details>
                  ) : <span className="text-zinc-400">—</span>}
                </Td>
                <Td className="text-xs">{r.ip ?? "—"}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/settings/audit-logs" />
      </Card>
    </>
  );
}
