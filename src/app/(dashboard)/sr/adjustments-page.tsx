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
import { AdjustmentDialog, SrReverseDialog } from "./sr-actions";

const TEXT = {
  writeOff: { title: "Shortage write-offs", basePath: "/sr/write-offs", api: "/api/v1/sr-write-offs", noun: "shortage write-off",
    explain: "A separate reversal is posted: Dr the rep's SR / DSR Receivable, Cr SR Shortage Write-off. The write-off itself and its date stay as posted, and the rep holds the amount again.", description: "Field cash an SR / DSR cannot account for, written off: Dr SR Shortage Write-off, Cr the rep's SR / DSR Receivable. Requested here; posted only when another approver approves it." },
  offset: { title: "Commission offsets", basePath: "/sr/offsets", api: "/api/v1/commission-offsets", noun: "commission offset",
    explain: "A separate reversal is posted: Dr the rep's SR / DSR Receivable, Cr the rep's Commission Payable. The offset itself and its date stay as posted; the rep holds the amount again and is owed the commission again.", description: "A shortage recovered from the rep's earned commission: Dr the rep's Commission Payable, Cr the rep's SR / DSR Receivable. Requested here; posted only when another approver approves it." },
} as const;

/** Shared list page for SR shortage write-offs and commission offsets (B3: maker-checker through the approval inbox). */
export async function AdjustmentsPage({ kind, searchParams }: { kind: AdjustmentKind; searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("sr", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const scope = scopeOf(auth);
  const canRequest = !scope && can(auth, "sr", "POST");
  const approver = !scope && can(auth, "sr", "APPROVE") && can(auth, "accounting", "APPROVE");
  const [{ rows, total, threshold }, reps] = await Promise.all([listAdjustments(kind, { ...q, status: params.status, repId: params.repId }, scope), scope ? Promise.resolve([]) : repOptions()]);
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
          <THead><tr><Th>No.</Th><Th>Date</Th><Th>SR / DSR</Th><Th>Reason</Th><Th align="right">Amount</Th><Th>Requested by</Th><Th>Status</Th><Th>Reversal</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={8}>Nothing here yet.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="font-mono text-xs">{r.no}</Td>
                <Td className="text-xs">{formatDate(r.date)}</Td>
                <Td className="text-xs"><Link href={`/sr/${r.rep.id}`} className="hover:text-brand-700 hover:underline">{r.rep.employee.name}</Link> ({r.rep.code})</Td>
                <Td className="max-w-md text-sm">{r.reason}{r.journalEntry && <div className="text-xs text-zinc-500">journal {r.journalEntry.entryNo}</div>}</Td>
                <Td align="right">{formatBDT(r.amount.toString())}</Td>
                <Td className="text-xs">{r.createdByName}</Td>
                <Td><SrStatusBadge status={r.status} />{r.decidedByName && <div className="text-xs text-zinc-500">{r.decidedByName}</div>}{r.pendingApprovalId && !scope && <div><Link href="/sr/approvals" className="text-xs text-brand-700 hover:underline">in approvals</Link></div>}</Td>
                <Td className="text-xs">
                  {r.reversal ? <>Reversed by <span className="font-mono">{r.reversal.reversalNo}</span> on {formatDate(r.reversal.date)}<br />{r.reversedByName}: {r.reversal.reason}{r.reversal.reversalEntry && <div className="text-zinc-500">journal {r.reversal.reversalEntry.entryNo}</div>}</>
                    : r.pendingReversalId ? (scope ? "reversal waiting for approval" : <Link href="/sr/approvals" className="text-brand-700 hover:underline">reversal waiting for approval</Link>)
                    : r.status === "POSTED" && approver && r.rep.status === "ACTIVE" && (r.reversalNeedsApproval || r.decidedById !== auth.user.id)
                      ? <SrReverseDialog path={`${t.api}/${r.id}/reverse`} title={`Reverse ${t.noun} ${r.no}`} needsApproval={r.reversalNeedsApproval} threshold={threshold} explain={t.explain} />
                    : r.status === "POSTED" && approver && r.rep.status !== "ACTIVE" ? <span className="text-zinc-400">rep inactive: reactivate to reverse</span>
                    : r.status === "POSTED" && approver ? <span className="text-zinc-400">you posted it: another user reverses</span> : null}
                </Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath={t.basePath} />
      </Card>
    </>
  );
}
