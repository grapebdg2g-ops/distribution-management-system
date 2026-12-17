import Link from "next/link";
import { Plus } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listQuery } from "@/server/http/handler";
import { listVouchers, VOUCHER_LABEL } from "@/server/modules/accounting/vouchers";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { DateRange, FilterSelect, SearchBox } from "@/components/ui/filters";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { VoucherStatusBadge } from "./status-badge";

export const metadata = { title: "Vouchers" };

export default async function VouchersPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("accounting");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const { rows, total } = await listVouchers({ ...q, type: params.type, status: params.status, from: params.from, to: params.to });
  return (
    <>
      <PageHeader title="Vouchers" description="Receipt, payment, contra and journal vouchers. Drafts reach the books only when posted."
        actions={can(auth, "accounting", "CREATE") && <Link href="/accounting/vouchers/new" className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700"><Plus className="h-4 w-4" />New voucher</Link>} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Number, narration, reference" />
          <FilterSelect name="type" label="Type" options={Object.entries(VOUCHER_LABEL).map(([value, label]) => ({ value, label }))} />
          <FilterSelect name="status" label="Status" options={[{ value: "DRAFT", label: "Draft" }, { value: "PENDING_APPROVAL", label: "Waiting for approval" }, { value: "POSTED", label: "Posted" }, { value: "REVERSED", label: "Reversed" }]} />
          <DateRange />
        </div>
        <Table>
          <THead><tr><Th>Date</Th><Th>Number</Th><Th>Type</Th><Th>Narration</Th><Th align="right">Amount (৳)</Th><Th>Status</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={6}>No vouchers.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td>{formatDate(r.date)}</Td>
                <Td className="font-mono text-xs"><Link href={`/accounting/vouchers/${r.id}`} className="text-brand-700 hover:underline">{r.voucherNo ?? "Draft"}</Link>{r.reference && <div className="font-sans text-zinc-500">Ref {r.reference}</div>}</Td>
                <Td>{VOUCHER_LABEL[r.type]}</Td>
                <Td className="max-w-sm truncate">{r.narration}</Td>
                <Td align="right">{formatBDT(r.amount, { symbol: false })}</Td>
                <Td><VoucherStatusBadge status={r.status} /></Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/accounting/vouchers" />
      </Card>
    </>
  );
}
