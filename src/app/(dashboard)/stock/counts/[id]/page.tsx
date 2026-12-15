import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { getCount } from "@/server/modules/stock/counts";
import { getCompany } from "@/server/modules/settings/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { dbDateToISO, formatDate } from "@/lib/dates";
import { StatusBadge } from "../../../purchases/badges";
import { DeleteDraftButton, PrintButton } from "../../../purchases/purchase-actions";
import { DecisionButtons } from "../../adjustments/decision";
import { CountSheet } from "../count-form";

export const metadata = { title: "Stock count" };

export default async function CountPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("stock");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const c = await getCount(id).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const company = await getCompany();
  const draft = c.status === "DRAFT";
  const mine = c.createdById === auth.user.id;
  const editable = draft && !c.pending && can(auth, "stock", "CREATE") && (mine || can(auth, "stock", "EDIT"));
  const canDecide = !!c.pending && !mine && c.pending.requestedById !== auth.user.id && can(auth, "approvals", "APPROVE") && can(auth, "stock", "APPROVE");
  return (
    <>
      <div className="hidden print:mb-4 print:block">
        <p className="text-lg font-semibold">{company.name}</p>
        <p className="mt-2 text-base font-semibold">Stock count {c.isDraft ? "(draft)" : c.countNo} · {formatDate(dbDateToISO(c.date))}</p>
      </div>
      <PageHeader
        title={c.isDraft ? "Draft stock count" : `Stock count ${c.countNo}`}
        description={<>{formatDate(dbDateToISO(c.date))} · {c.items.length} products · counted by {c.createdBy}{c.approvedBy ? ` · approved by ${c.approvedBy}` : ""} <StatusBadge status={c.status} /> {c.pending && <Badge tone="amber">awaiting approval</Badge>}</>}
        actions={<div className="flex flex-wrap items-start gap-2 print:hidden">
          {editable && (mine || can(auth, "stock", "DELETE")) && <DeleteDraftButton path={`/api/v1/stock-counts/${id}`} back="/stock/counts" />}
          {canDecide && <DecisionButtons path={`/api/v1/stock-adjustments/${c.adjustmentId}/decision`} label="this stock count" />}
          <PrintButton />
        </div>}
      />
      {c.pending && <Alert tone="warning" className="mb-4 print:hidden">Waiting for another user to approve the differences. {mine ? "You counted this stock, so you cannot approve it." : ""}</Alert>}
      {draft && !c.pending && c.lastRejected && <Alert tone="error" className="mb-4 print:hidden">The differences were rejected{c.lastRejected.decisionNote ? `: ${c.lastRejected.decisionNote}` : ""}. Correct the counts and submit again.</Alert>}
      {c.adjustment && c.adjustment.status === "POSTED" && <Alert tone="success" className="mb-4">Posted as adjustment <Link href={`/stock/adjustments/${c.adjustment.id}`} className="font-medium underline">{c.adjustment.adjustmentNo}</Link>.</Alert>}
      {!draft && !c.adjustment && <Alert tone="info" className="mb-4">No differences: the count matched the system and nothing was adjusted.</Alert>}
      {c.note && <p className="mb-3 text-sm text-zinc-600">Note: {c.note}</p>}
      <CountSheet id={id} note={c.note ?? ""} editable={editable} lines={c.items.map((i) => ({
        productId: i.productId, code: i.product.code, name: i.product.name, unit: i.product.unit.shortName, allowDecimal: i.product.unit.allowDecimal,
        systemQty: i.systemQty.toString(), countedQty: i.countedQty.toString(), currentQty: i.currentQty, moved: i.movedSinceSnapshot,
      }))} />
    </>
  );
}
