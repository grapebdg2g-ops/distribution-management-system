import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listDeposits } from "@/server/modules/sr/deposits";
import { repOptions } from "@/server/modules/sr/service";
import { moneyAccountOptions } from "@/server/modules/purchases/service";
import { scopeOf } from "@/server/modules/sr/scope";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { DateRange, FilterSelect, SearchBox } from "@/components/ui/filters";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { SrStatusBadge } from "../field-collections/status-badge";
import { DepositDialog } from "../sr-actions";

export const metadata = { title: "SR / DSR deposits" };

/** C3: field cash handed to the office. A self-service account sees its own rep's deposits only. */
export default async function DepositsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("sr", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const scope = scopeOf(auth);
  const canCreate = !scope && can(auth, "sr", "POST");
  const [{ rows, total }, reps, accounts] = await Promise.all([
    listDeposits({ ...q, status: params.status, repId: params.repId, from: params.from, to: params.to }, scope),
    scope ? Promise.resolve([]) : repOptions(),
    canCreate ? moneyAccountOptions() : Promise.resolve([]),
  ]);
  return (
    <>
      <PageHeader title="SR / DSR deposits" description="Field cash an SR / DSR handed to the office: Dr the cash or bank account, Cr the rep's SR / DSR Receivable. Posted at once; corrected only by reversal."
        actions={canCreate && <DepositDialog reps={reps} accounts={accounts} />} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Search deposit no., reference" />
          <FilterSelect name="status" label="Status" options={[{ value: "POSTED", label: "Posted" }, { value: "REVERSED", label: "Reversed" }]} />
          {!scope && <FilterSelect name="repId" label="SR / DSR" options={reps.map((r) => ({ value: r.id, label: `${r.name} (${r.code})` }))} />}
          <DateRange />
        </div>
        <Table>
          <THead><tr><Th>Deposit</Th><Th>Date</Th><Th>SR / DSR</Th><Th>Into</Th><Th>Reference</Th><Th align="right">Amount</Th><Th>Status</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={7}>No deposits match.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td><Link href={`/sr/deposits/${r.id}`} className="font-mono text-xs text-brand-700 hover:underline">{r.depositNo}</Link></Td>
                <Td className="text-xs">{formatDate(r.date)}</Td>
                <Td className="text-xs">{r.rep.employee.name} ({r.rep.code})</Td>
                <Td className="text-xs">{r.moneyAccount.name}</Td>
                <Td className="text-xs">{r.reference ?? ""}</Td>
                <Td align="right">{formatBDT(r.amount.toString())}</Td>
                <Td><SrStatusBadge status={r.status} /></Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/sr/deposits" />
      </Card>
    </>
  );
}
