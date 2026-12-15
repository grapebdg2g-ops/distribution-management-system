import { pageAccess } from "@/server/auth/current";
import { listLoginHistory } from "@/server/modules/audit/queries";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, SortTh, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { SearchBox, FilterSelect, DateRange } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/dates";

export const metadata = { title: "Login history" };

const REASONS: Record<string, string> = { UNKNOWN_USER: "Unknown user", BAD_PASSWORD: "Wrong password", BAD_PASSWORD_LOCKED: "Wrong password — account locked", LOCKED: "Account locked", INACTIVE: "Account inactive" };

export default async function LoginHistoryPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { allowed } = await pageAccess("audit");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const { rows, total } = await listLoginHistory({ ...q, success: params.success, from: params.from, to: params.to });
  return (
    <>
      <PageHeader title="Login history" description="Every sign-in attempt, successful or not." />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Search username or IP" />
          <FilterSelect name="success" label="Result" options={[{ value: "true", label: "Successful" }, { value: "false", label: "Failed" }]} />
          <DateRange />
        </div>
        <Table>
          <THead><tr><SortTh label="When" field="createdAt" params={params} basePath="/settings/login-history" /><Th>Username</Th><Th>Result</Th><Th>IP address</Th><Th>Device</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={5}>No sign-in attempts for these filters.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="whitespace-nowrap text-xs">{formatDateTime(r.createdAt)}</Td>
                <Td className="font-medium">{r.username}</Td>
                <Td>{r.success ? <Badge tone="green">success</Badge> : <Badge tone="red">{REASONS[r.reason ?? ""] ?? "failed"}</Badge>}</Td>
                <Td className="text-xs">{r.ip ?? "—"}</Td>
                <Td className="max-w-xs truncate text-xs" >{r.userAgent ?? "—"}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/settings/login-history" />
      </Card>
    </>
  );
}
