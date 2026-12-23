import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { listStatements, commissionRights } from "@/server/modules/sr/commission";
import { repOptions } from "@/server/modules/sr/service";
import { scopeOf } from "@/server/modules/sr/scope";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { FilterSelect } from "@/components/ui/filters";
import { formatBDT } from "@/lib/money";
import { CalculateDialog } from "./commission-actions";
import { StatementStatusBadge } from "./status-badge";
import { CommissionTabs } from "./tabs";

export const metadata = { title: "Commission statements" };

const monthLabel = (d: Date) => d.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/** P5-Q6, M3, §19: monthly commission statements. A self-service account sees its own rep's statements only. */
export default async function CommissionPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("sr", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const scope = scopeOf(auth);
  const rights = commissionRights(auth, scope);
  const [{ rows, total }, reps] = await Promise.all([
    listStatements({ ...q, status: params.status, repId: params.repId, month: params.month }, scope),
    scope ? Promise.resolve([]) : repOptions(),
  ]);
  return (
    <>
      <PageHeader title="Commission" description="Monthly commission on net collected sales for each SR / DSR. Calculated after the month ends, approved by a second person, then posted: Dr Commission Expense, Cr the rep's Commission Payable."
        actions={rights.post && <CalculateDialog reps={reps} />} />
      <CommissionTabs active="statements" showRules={!scope} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <FilterSelect name="status" label="Status" options={[{ value: "DRAFT", label: "Draft" }, { value: "SUBMITTED", label: "Submitted" }, { value: "POSTED", label: "Posted" }]} />
          {!scope && <FilterSelect name="repId" label="SR / DSR" options={reps.map((r) => ({ value: r.id, label: `${r.name} (${r.code})` }))} />}
        </div>
        <Table>
          <THead><tr><Th>Statement</Th><Th>Month</Th><Th>SR / DSR</Th><Th align="right">Lines</Th><Th align="right">Base</Th><Th align="right">Commission</Th><Th>Status</Th><Th>Journal</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={8}>No commission statements match.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td><Link href={`/sr/commission/${r.id}`} className="font-mono text-xs text-brand-700 hover:underline">{r.statementNo}</Link></Td>
                <Td className="text-xs">{monthLabel(r.month)}</Td>
                <Td className="text-xs">{r.rep.employee.name} ({r.rep.code}, {r.rep.type})</Td>
                <Td align="right">{r._count.lines}</Td>
                <Td align="right">{formatBDT(r.base.toString())}</Td>
                <Td align="right" className="font-medium">{formatBDT(r.amount.toString())}</Td>
                <Td><StatementStatusBadge status={r.status} /></Td>
                <Td className="font-mono text-xs">{r.journalEntry?.entryNo ?? ""}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/sr/commission" />
      </Card>
    </>
  );
}
