import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listAdjustments, type AdjustmentKind } from "@/server/modules/sr/adjustments";
import { repOptions } from "@/server/modules/sr/service";
import { scopeOf } from "@/server/modules/sr/scope";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { FilterSelect } from "@/components/ui/filters";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { SrStatusBadge } from "./field-collections/status-badge";
import { AdjustmentDialog } from "./sr-actions";

const TEXT = {
  writeOff: { title: "Shortage write-offs", basePath: "/sr/write-offs", description: "Field cash an SR / DSR cannot account for, written off: Dr SR Shortage Write-off, Cr the rep's SR / DSR Receivable. Requested here; posted only when another approver approves it." },
  offset: { title: "Commission offsets", basePath: "/sr/offsets", description: "A shortage recovered from the rep's earned commission: Dr the rep's Commission Payable, Cr the rep's SR / DSR Receivable. Requested here; posted only when another approver approves it." },
} as const;

/** Shared list page for SR shortage write-offs and commission offsets (B3: maker-checker through the approval inbox). */
export async function AdjustmentsPage({ kind, searchParams }: { kind: AdjustmentKind; searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("sr", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const scope = scopeOf(auth);
  const canRequest = !scope && can(auth, "sr", "POST");
  const [{ rows, total }, reps] = await Promise.all([listAdjustments(kind, { ...q, status: params.status, repId: params.repId }, scope), scope ? Promise.resolve([]) : repOptions()]);
  const t = TEXT[kind];
  return (
    <>
      <PageHeader title={t.title} description={t.description} actions={canRequest && <AdjustmentDialog kind={kind} reps={reps} />} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <FilterSelect name="status" label="Status" options={[{ value: "PENDING", label: "Waiting for approval" }, { value: "POSTED", label: "Posted" }, { value: "REJECTED", label: "Rejected" }]} />
          {!scope && <FilterSelect name="repId" label="SR / DSR" options={reps.map((r) => ({ value: r.id, label: `${r.name} (${r.code})` }))} />}
        </div>
        <Table>
          <THead><tr><Th>No.</Th><Th>Date</Th><Th>SR / DSR</Th><Th>Reason</Th><Th align="right">Amount</Th><Th>Requested by</Th><Th>Status</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={7}>Nothing here yet.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="font-mono text-xs">{r.no}</Td>
                <Td className="text-xs">{formatDate(r.date)}</Td>
                <Td className="text-xs"><Link href={`/sr/${r.rep.id}`} className="hover:text-brand-700 hover:underline">{r.rep.employee.name}</Link> ({r.rep.code})</Td>
                <Td className="max-w-md text-sm">{r.reason}{r.journalEntry && <div className="text-xs text-zinc-500">journal {r.journalEntry.entryNo}</div>}</Td>
                <Td align="right">{formatBDT(r.amount.toString())}</Td>
                <Td className="text-xs">{r.createdByName}</Td>
                <Td><SrStatusBadge status={r.status} />{r.decidedByName && <div className="text-xs text-zinc-500">{r.decidedByName}</div>}{r.pendingApprovalId && !scope && <div><Link href="/sr/approvals" className="text-xs text-brand-700 hover:underline">in approvals</Link></div>}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath={t.basePath} />
      </Card>
    </>
  );
}
