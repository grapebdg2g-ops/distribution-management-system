import Link from "next/link";
import { Plus } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listCounts } from "@/server/modules/stock/counts";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { FilterSelect, SearchBox } from "@/components/ui/filters";
import { dbDateToISO, formatDate } from "@/lib/dates";
import { StatusBadge } from "../../purchases/badges";

export const metadata = { title: "Stock counts" };

const btn = "inline-flex h-10 items-center gap-2 rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700";

export default async function CountsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("stock");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const { rows, total } = await listCounts({ ...q, status: params.status });
  return (
    <>
      <PageHeader title="Stock counts" description="Count what is on the shelf. Differences post as a physical-count adjustment once another user approves them."
        actions={can(auth, "stock", "CREATE") && <Link href="/stock/counts/new" className={btn}><Plus className="h-4 w-4" />New count sheet</Link>} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Count no." />
          <FilterSelect name="status" label="Status" options={[{ value: "DRAFT", label: "Draft" }, { value: "POSTED", label: "Posted" }]} />
        </div>
        <Table>
          <THead><tr><Th>Date</Th><Th>Count</Th><Th align="right">Products</Th><Th align="right">Differences</Th><Th>Counted by</Th><Th>Approved by</Th><Th>Status</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={7}>No stock counts.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td>{formatDate(dbDateToISO(r.date))}</Td>
                <Td><Link href={`/stock/counts/${r.id}`} className="font-medium text-brand-700 hover:underline">{r.isDraft ? "Draft" : r.countNo}</Link></Td>
                <Td align="right">{r._count.items}</Td>
                <Td align="right">{r.variances}</Td>
                <Td className="text-xs">{r.createdBy}</Td>
                <Td className="text-xs">{r.approvedBy ?? "—"}</Td>
                <Td><StatusBadge status={r.status} /> {r.awaitingApproval && <Badge tone="amber">awaiting approval</Badge>}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/stock/counts" />
      </Card>
    </>
  );
}
