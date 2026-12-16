import Link from "next/link";
import { notFound } from "next/navigation";
import { Pencil } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { getAdjustment } from "@/server/modules/stock/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td } from "@/components/ui/table";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { formatBDT, formatNumber } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { ADJUSTMENT_REASONS } from "@/lib/validation/stock";
import { StatusBadge } from "../../../purchases/badges";
import { DeleteDraftButton, PrintButton } from "../../../purchases/purchase-actions";
import { DecisionButtons, SubmitForApproval } from "../decision";

export const metadata = { title: "Stock adjustment" };

export default async function AdjustmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("stock");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const a = await getAdjustment(id).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const draft = a.status === "DRAFT";
  const mine = a.createdById === auth.user.id;
  const canMake = !a.fromCount && can(auth, "stock", "CREATE") && (mine || can(auth, "stock", "EDIT"));
  const canDecide = !!a.pending && !mine && a.pending.requestedById !== auth.user.id && can(auth, "approvals", "APPROVE")
    && (!a.fromCount || (a.fromCount.createdById !== auth.user.id && can(auth, "stock", "APPROVE")));
  return (
    <>
      <PageHeader
        title={draft ? "Draft stock adjustment" : `Stock adjustment ${a.adjustmentNo}`}
        description={<>{ADJUSTMENT_REASONS[a.reason as keyof typeof ADJUSTMENT_REASONS]} · {formatDate(a.date)} · by {a.createdBy}{a.fromCount && <> · from <Link href={`/stock/counts/${a.fromCount.id}`} className="text-brand-700 hover:underline">{a.fromCount.countNo.startsWith("DRAFT-") ? "a stock count" : a.fromCount.countNo}</Link></>} <StatusBadge status={a.status} /> {a.pending && <Badge tone="amber">awaiting approval</Badge>}</>}
        actions={<>
          {draft && canMake && <Link href={`/stock/adjustments/${id}/edit`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"><Pencil className="h-4 w-4" />Edit</Link>}
          {draft && canMake && <DeleteDraftButton path={`/api/v1/stock-adjustments/${id}`} back="/stock/adjustments" />}
          {draft && canMake && !a.pending && <SubmitForApproval id={id} />}
          {canDecide && <DecisionButtons path={`/api/v1/stock-adjustments/${id}/decision`} label="this adjustment" />}
          {!draft && <PrintButton />}
        </>}
      />
      {a.pending && mine && <Alert tone="info" className="mb-4">Waiting for another user to approve. You cannot approve your own adjustment.</Alert>}
      <Card className="mb-4">
        <Table>
          <THead><tr><Th>Product</Th><Th align="right">Change</Th><Th align="right">Unit cost</Th><Th align="right">Value (৳)</Th><Th>Note</Th></tr></THead>
          <TBody>{a.items.map((i) => (
            <tr key={i.id}>
              <Td><span className="font-medium">{i.product.name}</span> <span className="text-xs text-zinc-500">{i.product.code}</span></Td>
              <Td align="right" className={i.qty.gt(0) ? "text-emerald-700" : "text-red-600"}>{i.qty.gt(0) ? "+" : ""}{formatNumber(i.qty.toString(), 3)} {i.product.unit.shortName}</Td>
              <Td align="right">{i.unitCost ? formatNumber(i.unitCost.toString(), 4) : <span className="text-xs text-zinc-500">avg at posting</span>}</Td>
              <Td align="right">{i.value ? formatBDT(i.value, { symbol: false }) : "—"}</Td>
              <Td className="text-xs">{i.note}</Td>
            </tr>
          ))}</TBody>
        </Table>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card><CardBody className="space-y-1 text-sm">
          {a.note && <p><span className="text-zinc-500">Note: </span>{a.note}</p>}
          {a.netValue && <p><span className="text-zinc-500">Net stock value change: </span><span className="font-semibold">{formatBDT(a.netValue)}</span></p>}
          {a.approvedBy && <p className="text-xs text-zinc-500">Approved and posted by {a.approvedBy}{a.approvedAt ? ` on ${formatDateTime(a.approvedAt)}` : ""}</p>}
          {a.journalEntry && <p className="text-xs text-zinc-500">Journal {a.journalEntry.entryNo}</p>}
        </CardBody></Card>
        <Card>
          <CardHeader title="Approval history" />
          <Table>
            <THead><tr><Th>Requested</Th><Th>Decision</Th><Th>Note</Th></tr></THead>
            <TBody>
              {a.approvals.length === 0 && <tr><Td colSpan={3} className="text-zinc-500">Not submitted yet.</Td></tr>}
              {a.approvals.map((r) => (
                <tr key={r.id}>
                  <Td className="text-xs">{r.requestedBy.fullName}<br />{formatDateTime(r.createdAt)}</Td>
                  <Td className="text-xs"><Badge tone={r.status === "APPROVED" ? "green" : r.status === "PENDING" ? "amber" : r.status === "REJECTED" ? "red" : "gray"}>{r.status.toLowerCase()}</Badge>{r.decidedBy && <><br />{r.decidedBy.fullName}</>}</Td>
                  <Td className="text-xs">{r.decisionNote ?? ""}</Td>
                </tr>
              ))}
            </TBody>
          </Table>
        </Card>
      </div>
    </>
  );
}
