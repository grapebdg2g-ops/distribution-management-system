import Link from "next/link";
import { Plus } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listAdjustments } from "@/server/modules/stock/service";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { FilterSelect, SearchBox } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { ADJUSTMENT_REASONS } from "@/lib/validation/stock";
import { StatusBadge } from "../../purchases/badges";

export const metadata = { title: "Stock adjustments" };

export default async function AdjustmentsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("stock");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const { rows, total } = await listAdjustments({ ...q, status: params.status, reason: params.reason });
  return (
    <>
      <PageHeader title="Stock adjustments" description="Damage, expiry, loss and count corrections. Each one needs a second person’s approval before it posts."
        actions={can(auth, "stock", "CREATE") && <Link href="/stock/adjustments/new" className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700"><Plus className="h-4 w-4" />New adjustment</Link>} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Adjustment no. or note" />
          <FilterSelect name="status" label="Status" options={[{ value: "DRAFT", label: "Draft" }, { value: "POSTED", label: "Posted" }]} />
          <FilterSelect name="reason" label="Reason" options={Object.entries(ADJUSTMENT_REASONS).map(([value, label]) => ({ value, label }))} />
        </div>
        <Table>
          <THead><tr><Th>Date</Th><Th>Adjustment</Th><Th>Reason</Th><Th align="right">Lines</Th><Th align="right">Value change (৳)</Th><Th>Created by</Th><Th>Status</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={7}>No stock adjustments.</EmptyRow>}
            {rows.map((a) => (
              <tr key={a.id}>
                <Td>{formatDate(a.date)}</Td>
                <Td><Link href={`/stock/adjustments/${a.id}`} className="font-medium text-brand-700 hover:underline">{a.isDraft ? "Draft" : a.adjustmentNo}</Link></Td>
                <Td>{ADJUSTMENT_REASONS[a.reason as keyof typeof ADJUSTMENT_REASONS]}</Td>
                <Td align="right">{a.lines}</Td>
                <Td align="right">{a.netValue ? formatBDT(a.netValue, { symbol: false }) : "—"}</Td>
                <Td className="text-xs">{a.createdBy}{a.approvedBy && <><br />Approved: {a.approvedBy}</>}</Td>
                <Td><div className="flex gap-1"><StatusBadge status={a.status} />{a.pendingApproval && <Badge tone="amber">awaiting approval</Badge>}</div></Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/stock/adjustments" />
      </Card>
    </>
  );
}
