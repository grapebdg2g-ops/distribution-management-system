import Link from "next/link";
import { notFound } from "next/navigation";
import { Download } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { getImport, mayDecideImport } from "@/server/modules/imports/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td } from "@/components/ui/table";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { IMPORT_SPECS, type ImportTypeKey } from "@/lib/imports";
import { formatDate, formatDateTime } from "@/lib/dates";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { ImportStatusBadge } from "../status";
import { RowFilter } from "./row-filter";
import { DecisionButtons } from "../../../stock/adjustments/decision";

export const metadata = { title: "Import preview" };
const PAGE = 100;

export default async function ImportPreviewPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("imports");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const sp = await searchParams;
  const job = await getImport(id).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const spec = IMPORT_SPECS[job.type as ImportTypeKey];
  const show = sp.show ?? (job.errorRows + job.duplicateRows ? "problems" : "all");
  const filtered = job.rows.filter((r) => show === "all" || (show === "problems" ? r.status !== "VALID" : r.status === "VALID"));
  const page = Math.max(1, Number(sp.page) || 1);
  const visible = filtered.slice((page - 1) * PAGE, page * PAGE);
  const ready = job.status === "VALIDATED";
  const pending = job.approvals.find((a) => a.status === "PENDING");
  const lastDecided = job.approvals.find((a) => a.status === "REJECTED");
  const needsApproval = !!spec.requiresApproval;
  return (
    <>
      <PageHeader
        title={`${spec.label}: ${job.fileName}`}
        description={<>Uploaded {formatDateTime(job.createdAt)} by {job.createdBy.fullName}{job.date ? ` · opening date ${formatDate(job.date)}` : ""} <ImportStatusBadge status={job.status} /></>}
        actions={<>
          {job.errorRows + job.duplicateRows > 0 && <a href={`/api/v1/imports/${id}/errors`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"><Download className="h-4 w-4" />Error report</a>}
          {ready && can(auth, "imports", "CREATE") && <ConfirmAction label="Cancel import" title="Cancel this import?" message="Nothing has been imported. The preview is kept for reference." path={`/api/v1/imports/${id}/cancel`} />}
          {ready && needsApproval && !pending && can(auth, "imports", "POST") && (
            <ConfirmAction
              variant="primary" label="Submit for approval" title="Submit for approval?" path={`/api/v1/imports/${id}/submit`}
              message={<>
                <p>{job.validRows} row(s) will be sent to an approver with accounting approval rights (not you). Nothing posts until they approve.</p>
                <p className="mt-2 font-medium text-zinc-800">On approval the file is checked again and posted as one journal entry{job.type === "OPENING_STOCK" ? " with stock movements" : ""} dated {formatDate(job.date)}, against Opening Balance Equity. Posted entries are corrected only by reversal.</p>
              </>}
            />
          )}
          {ready && pending && mayDecideImport(auth, job, { requestedById: pending.requestedById, type: "OPENING_BALANCE_IMPORT" }) && (
            <DecisionButtons path={`/api/v1/approvals/${pending.id}/decision`} label="these opening balances" />
          )}
          {ready && !needsApproval && can(auth, "imports", "POST") && (
            <ConfirmAction
              variant="primary" label={`Import ${job.validRows} row(s)`} title="Import the valid rows?" idempotent path={`/api/v1/imports/${id}/commit`}
              message={<>
                <p>{job.validRows} valid row(s) will be saved in one step. {job.errorRows + job.duplicateRows > 0 && `${job.errorRows + job.duplicateRows} row(s) with problems will be skipped; fix them and import them in a new file.`}</p>
                {spec.financial && <p className="mt-2 font-medium text-zinc-800">This posts journal entries{job.type === "OPENING_STOCK" ? " and stock movements" : ""} dated {formatDate(job.date)}. Posted entries are corrected only by reversal.</p>}
              </>}
            />
          )}
        </>}
      />
      {ready && !pending && !can(auth, "imports", "POST") && <Alert tone="info" className="mb-4">The file is checked. A user with import-posting rights must {needsApproval ? "submit it for approval" : "complete the import"}.</Alert>}
      {ready && pending && <Alert tone="warning" className="mb-4">Submitted for approval by {pending.requestedBy.fullName} on {formatDateTime(pending.createdAt)}. It posts when an approver with accounting approval rights (not the uploader or the submitter) approves it.</Alert>}
      {lastDecided && job.status === "CANCELLED" && <Alert tone="error" className="mb-4">Rejected by {lastDecided.decidedBy?.fullName ?? "an approver"}: {lastDecided.decisionNote}. Upload a corrected file.</Alert>}
      {job.status === "FAILED" && <Alert tone="error" className="mb-4">No row can be imported. Download the error report, fix the file and upload it again.</Alert>}
      {job.status === "COMMITTED" && <Alert tone="success" className="mb-4">Imported {job.validRows} row(s) on {formatDateTime(job.committedAt)}.{job.journalEntry ? ` Journal ${job.journalEntry.entryNo}.` : ""}</Alert>}
      {job.unknownHeaders.length > 0 && <Alert tone="warning" className="mb-4">Ignored column(s): {job.unknownHeaders.join(", ")}.</Alert>}
      <div className="mb-4 grid gap-4 sm:grid-cols-4">
        {[["Rows", job.totalRows, "text-zinc-900"], ["Valid", job.validRows, "text-emerald-700"], ["Duplicates", job.duplicateRows, "text-amber-700"], ["Errors", job.errorRows, "text-red-600"]].map(([l, n, c]) => (
          <Card key={l as string}><CardBody><p className="text-xs uppercase text-zinc-500">{l}</p><p className={`mt-1 text-2xl font-semibold ${c}`}>{n}</p></CardBody></Card>
        ))}
      </div>
      <Card>
        <div className="flex items-center justify-between border-b border-zinc-100 p-3"><RowFilter value={show} /><span className="text-xs text-zinc-500">{filtered.length} row(s)</span></div>
        <Table>
          <THead><tr><Th>Row</Th><Th>Result</Th>{spec.columns.map((c) => <Th key={c.key}>{c.header}</Th>)}</tr></THead>
          <TBody>
            {visible.map((r) => (
              <tr key={r.row} className={r.status === "ERROR" ? "bg-red-50/50" : r.status === "DUPLICATE" ? "bg-amber-50/50" : ""}>
                <Td className="text-xs text-zinc-500">{r.row}</Td>
                <Td className="min-w-56 text-xs">
                  <Badge tone={r.status === "VALID" ? "green" : r.status === "DUPLICATE" ? "amber" : "red"}>{r.status.toLowerCase()}</Badge>
                  {r.messages.map((m) => <div key={m} className="mt-1 text-zinc-700">{m}</div>)}
                  {r.notes?.map((m) => <div key={m} className="mt-1 text-blue-700">{m}</div>)}
                </Td>
                {spec.columns.map((c) => <Td key={c.key} className="text-xs">{r.raw[c.key] ?? ""}</Td>)}
              </tr>
            ))}
          </TBody>
        </Table>
        {filtered.length > PAGE && (
          <div className="flex justify-end gap-2 border-t border-zinc-100 p-3 text-sm">
            {page > 1 && <Link href={`?show=${show}&page=${page - 1}`} className="text-brand-700 hover:underline">Previous</Link>}
            <span className="text-zinc-500">Page {page} of {Math.ceil(filtered.length / PAGE)}</span>
            {page * PAGE < filtered.length && <Link href={`?show=${show}&page=${page + 1}`} className="text-brand-700 hover:underline">Next</Link>}
          </div>
        )}
      </Card>
    </>
  );
}
