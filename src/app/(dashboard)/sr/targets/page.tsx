import Link from "next/link";
import { Download, Lock } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { prisma } from "@/server/db";
import { scopeOf } from "@/server/modules/sr/scope";
import { targetAchievementReport, targetRights } from "@/server/modules/sr/targets";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { FilterSelect } from "@/components/ui/filters";
import { formatBDT } from "@/lib/money";
import { monthLabel } from "@/lib/target-calc";
import { todayISO } from "@/lib/dates";
import { EditTargetDialog, MonthFilter, SetTargetDialog } from "./target-actions";

export const metadata = { title: "Targets" };

const btn = "inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50";

/** Achievement % (2 decimals, half up); "—" for a zero or missing target (T10, T15); negative shown as it is (U2). */
function Pct({ p }: { p: string | null }) {
  if (p === null) return <span className="text-zinc-400">—</span>;
  return <span className={Number(p) < 0 ? "text-red-700" : Number(p) >= 100 ? "text-emerald-700" : ""}>{p} %</span>;
}
const money = (v: string | null) => (v === null ? <span className="text-zinc-400">Not set</span> : formatBDT(v));
const signed = (v: string | null) => (v === null ? <span className="text-zinc-400">—</span> : <span className={Number(v) < 0 ? "text-red-700" : ""}>{formatBDT(v)}</span>);

/**
 * Phase 5 Step 5 (M4): monthly sales and collection targets and achievement per SR / DSR, from posted documents.
 * Self-service accounts see their own rep only, read-only (T7).
 */
export default async function TargetsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("sr", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const sp = await searchParams;
  const scope = scopeOf(auth);
  const rights = targetRights(auth, scope);
  const month = sp.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month) ? sp.month : todayISO().slice(0, 7);
  const filters = {
    month,
    ...(sp.repType === "SR" || sp.repType === "DSR" ? { repType: sp.repType } : {}),
    ...(sp.areaId ? { areaId: sp.areaId } : {}),
    ...(sp.supervisorId ? { supervisorId: sp.supervisorId } : {}),
    ...(sp.repStatus === "ACTIVE" || sp.repStatus === "INACTIVE" ? { repStatus: sp.repStatus } : {}),
  };
  let report: Awaited<ReturnType<typeof targetAchievementReport>> | null = null;
  let error: string | null = null;
  try { report = await targetAchievementReport(filters, scope); } catch (e) { if (e instanceof AppError) error = e.message; else throw e; }
  const [areas, supervisors] = scope ? [[], []] : await Promise.all([
    prisma.area.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.salesRepresentative.findMany({ where: { type: "SR" }, select: { id: true, code: true, employee: { select: { name: true } } }, orderBy: { code: "asc" } }),
  ]);
  const exportQs = new URLSearchParams(filters as Record<string, string>).toString();
  return (
    <>
      <PageHeader title="Targets"
        description={scope
          ? "Your monthly sales and collection targets and what you achieved, from posted invoices, returns and collections."
          : "Monthly sales and collection targets per SR / DSR, and achievement from posted documents. A month's target is frozen once that SR / DSR's commission statement for the month is posted."}
        actions={rights.export && report ? <a href={`/api/v1/targets/export?${exportQs}`} className={btn}><Download className="h-4 w-4" />Export CSV</a> : undefined} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <MonthFilter value={month} />
          {!scope && <FilterSelect name="repType" label="Type" options={[{ value: "SR", label: "SR" }, { value: "DSR", label: "DSR" }]} />}
          {!scope && <FilterSelect name="areaId" label="Area" options={areas.map((a) => ({ value: a.id, label: a.name }))} />}
          {!scope && <FilterSelect name="supervisorId" label="Supervisor" options={supervisors.map((s) => ({ value: s.id, label: `${s.employee.name} (${s.code})` }))} />}
          {!scope && <FilterSelect name="repStatus" label="Status" options={[{ value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }]} />}
        </div>
        {error && <div className="p-3"><Alert tone="error">{error}</Alert></div>}
        <Table>
          <THead>
            <tr>
              <Th>SR / DSR</Th>
              <Th align="right">Sales target</Th><Th align="right">Sales achieved</Th><Th align="right">%</Th><Th align="right">Variance</Th>
              <Th align="right">Collection target</Th><Th align="right">Collected</Th><Th align="right">%</Th><Th align="right">Variance</Th>
              <Th>Status</Th><Th />
            </tr>
          </THead>
          <TBody>
            {report && report.rows.length === 0 && <EmptyRow colSpan={11}>No SR / DSR matches for {monthLabel(month)}.</EmptyRow>}
            {report?.rows.map((r) => {
              const rep = { id: r.repId, code: r.repCode, name: r.repName, type: r.repType };
              return (
                <tr key={`${r.repId}-${r.month}`}>
                  <Td>
                    <Link href={`/sr/${r.repId}`} className="font-medium hover:text-brand-700 hover:underline">{r.repName}</Link>{" "}
                    <span className="font-mono text-xs text-zinc-500">{r.repCode}</span>{" "}
                    <Badge tone={r.repType === "SR" ? "brand" : "blue"}>{r.repType}</Badge>
                    {r.repStatus !== "ACTIVE" && <> <Badge tone="gray">inactive</Badge></>}
                    {r.note && <p className="text-xs text-zinc-500">{r.note}</p>}
                  </Td>
                  <Td align="right">{money(r.salesTarget)}</Td>
                  <Td align="right" className="font-medium">{signed(r.salesAchieved)}</Td>
                  <Td align="right"><Pct p={r.salesPercent} /></Td>
                  <Td align="right">{signed(r.salesVariance)}</Td>
                  <Td align="right">{money(r.collectionTarget)}</Td>
                  <Td align="right" className="font-medium">{signed(r.collectionAchieved)}</Td>
                  <Td align="right"><Pct p={r.collectionPercent} /></Td>
                  <Td align="right">{signed(r.collectionVariance)}</Td>
                  <Td className="text-xs">
                    {r.frozen
                      ? <span className="inline-flex items-center gap-1 text-zinc-600" title={`Commission statement ${r.statementNo} is posted`}><Lock className="h-3.5 w-3.5" />Frozen · {r.statementNo}</span>
                      : <span className="text-zinc-500">Open</span>}
                  </Td>
                  <Td>
                    <div className="flex justify-end gap-2">
                      <Link href={`/sr/targets/detail?repId=${r.repId}&month=${r.month}`} className="inline-flex h-8 items-center rounded-lg border border-zinc-300 bg-white px-3 text-sm text-zinc-700 hover:bg-zinc-50">Details</Link>
                      {rights.edit && !r.frozen && r.targetId && r.version && (
                        <EditTargetDialog rep={rep} month={r.month} target={{ id: r.targetId, version: r.version, salesTarget: r.salesTarget!, collectionTarget: r.collectionTarget!, note: r.note }} />
                      )}
                      {rights.edit && !r.frozen && !r.targetId && r.repStatus === "ACTIVE" && <SetTargetDialog rep={rep} month={r.month} />}
                    </div>
                  </Td>
                </tr>
              );
            })}
          </TBody>
          {report && report.rows.length > 0 && (
            <tfoot className="border-t border-zinc-200 bg-zinc-50 text-sm font-medium">
              <tr>
                <Td>Total ({report.rows.length})</Td>
                <Td align="right">{formatBDT(report.totals.salesTarget)}</Td><Td align="right">{signed(report.totals.salesAchieved)}</Td><Td /><Td />
                <Td align="right">{formatBDT(report.totals.collectionTarget)}</Td><Td align="right">{signed(report.totals.collectionAchieved)}</Td><Td /><Td />
                <Td /><Td />
              </tr>
            </tfoot>
          )}
        </Table>
      </Card>
      <p className="mt-3 text-xs text-zinc-500">
        Sales: goods value after discounts of invoices dated in the month, less returns and invoice reversals dated in the month (VAT, delivery charge and round-off excluded).
        Collections: amounts allocated in the month to the SR / DSR&apos;s invoices, whoever collected, less collection reversals dated in the month; returns and refunds do not reduce collections.
        Each document counts on its own date; a reversal counts in its own month, so earlier months stay as they were. % is shown as — when the target is zero.
      </p>
    </>
  );
}
