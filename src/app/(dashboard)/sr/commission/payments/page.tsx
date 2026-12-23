import { pageAccess } from "@/server/auth/current";
import { commissionRights, listCommissionPayments } from "@/server/modules/sr/commission";
import { repOptions } from "@/server/modules/sr/service";
import { repBalance } from "@/server/modules/sr/ledger";
import { moneyAccountOptions } from "@/server/modules/purchases/service";
import { scopeOf } from "@/server/modules/sr/scope";
import { listQuery } from "@/server/http/handler";
import { prisma } from "@/server/db";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { FilterSelect } from "@/components/ui/filters";
import { formatBDT, moneyStr } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import Link from "next/link";
import { PayCommissionDialog } from "../commission-actions";
import { SrReverseDialog } from "../../sr-actions";
import { CommissionTabs } from "../tabs";

export const metadata = { title: "Commission payments" };

/** G7: commission paid to SR / DSRs: Dr Commission Payable (rep), Cr the money account. OD-36: corrected by a reversal document. */
export default async function CommissionPaymentsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("sr", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const scope = scopeOf(auth);
  const rights = commissionRights(auth, scope);
  const [{ rows, total, threshold }, reps, accounts] = await Promise.all([
    listCommissionPayments({ ...q, repId: params.repId }, scope),
    repOptions([], scope),
    rights.post ? moneyAccountOptions() : Promise.resolve([]),
  ]);
  const owed = await Promise.all(reps.map(async (r) => ({ ...r, owed: moneyStr(await repBalance(prisma, r.id, "COMMISSION_PAYABLE")) })));
  const payable = owed.filter((r) => Number(r.owed) > 0);
  return (
    <>
      <PageHeader title="Commission" description="Commission paid to SR / DSRs from a cash or bank account. A payment can never be more than the commission the rep is owed."
        actions={rights.post && <PayCommissionDialog reps={payable} accounts={accounts} />} />
      <CommissionTabs active="payments" showRules={!scope} />
      <Card className="mb-4">
        <div className="border-b border-zinc-100 px-4 py-3 text-sm font-semibold text-zinc-800">Commission owed</div>
        <Table>
          <THead><tr><Th>SR / DSR</Th><Th align="right">Commission Payable</Th></tr></THead>
          <TBody>
            {owed.filter((r) => Number(r.owed) !== 0).length === 0 && <EmptyRow colSpan={2}>No commission is owed.</EmptyRow>}
            {owed.filter((r) => Number(r.owed) !== 0).map((r) => (
              <tr key={r.id}><Td className="text-xs">{r.name} ({r.code}, {r.type})</Td><Td align="right" className={Number(r.owed) < 0 ? "text-red-700" : "font-medium"}>{formatBDT(r.owed)}</Td></tr>
            ))}
          </TBody>
        </Table>
      </Card>
      <Card>
        {!scope && (
          <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
            <FilterSelect name="repId" label="SR / DSR" options={reps.map((r) => ({ value: r.id, label: `${r.name} (${r.code})` }))} />
          </div>
        )}
        <Table>
          <THead><tr><Th>Payment</Th><Th>Date</Th><Th>SR / DSR</Th><Th>Paid from</Th><Th>Reference</Th><Th align="right">Amount</Th><Th>Journal</Th><Th>By</Th><Th>Reversal</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={9}>No commission payments yet.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="font-mono text-xs">{r.paymentNo}</Td>
                <Td className="text-xs">{formatDate(r.date)}</Td>
                <Td className="text-xs">{r.rep.employee.name} ({r.rep.code})</Td>
                <Td className="text-xs">{r.moneyAccount.name}</Td>
                <Td className="text-xs">{r.reference ?? ""}</Td>
                <Td align="right" className="whitespace-nowrap font-medium">{formatBDT(r.amount.toString())}</Td>
                <Td className="font-mono text-xs">{r.journalEntry.entryNo}</Td>
                <Td className="text-xs">{r.createdByName}</Td>
                <Td className="text-xs">
                  {r.reversal ? <>Reversed by <span className="font-mono">{r.reversal.reversalNo}</span> on {formatDate(r.reversal.date)}<br />{r.reversedByName}: {r.reversal.reason}<div className="text-zinc-500">journal {r.reversal.journalEntry.entryNo}</div></>
                    : r.reversalPending ? (scope ? "reversal waiting for approval" : <Link href="/sr/approvals" className="text-brand-700 hover:underline">reversal waiting for approval</Link>)
                    : !rights.approve ? null
                    : r.rep.status !== "ACTIVE" ? <span className="text-zinc-400">rep inactive: reactivate to reverse</span>
                    : !r.reversalNeedsApproval && r.createdById === auth.user.id ? <span className="text-zinc-400">you recorded it: another user reverses</span>
                    : <SrReverseDialog path={`/api/v1/commission-payments/${r.id}/reverse`} title={`Reverse commission payment ${r.paymentNo}`} needsApproval={r.reversalNeedsApproval} threshold={threshold}
                        explain={`${formatBDT(r.amount.toString())} goes back into ${r.moneyAccount.name} and ${r.rep.employee.name} is owed it again. Reverse only when the money is really back in the account; then record the right payment.`} />}
                </Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/sr/commission/payments" />
      </Card>
    </>
  );
}
