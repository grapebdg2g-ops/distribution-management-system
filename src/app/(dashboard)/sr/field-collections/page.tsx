import Link from "next/link";
import { Plus } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listFieldCollections } from "@/server/modules/sr/field-collections";
import { repOptions } from "@/server/modules/sr/service";
import { scopeOf } from "@/server/modules/sr/scope";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { DateRange, FilterSelect, SearchBox } from "@/components/ui/filters";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { SrStatusBadge } from "./status-badge";

export const metadata = { title: "Field collections" };

/** Field collections (C2). A self-service account sees its own rep's entries and the entries it made. */
export default async function FieldCollectionsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("sr", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const scope = scopeOf(auth);
  const [{ rows, total, pending }, reps] = await Promise.all([
    listFieldCollections({ ...q, status: params.status, repId: params.repId, from: params.from, to: params.to }, auth),
    scope ? Promise.resolve([]) : repOptions(),
  ]);
  return (
    <>
      <PageHeader title="Field collections" description="Cash SR / DSRs collected from customers. An entry changes nothing until another user posts it; then the customer's dues go down and the rep holds the cash until it is deposited."
        actions={can(auth, "field_collections", "CREATE") && <Link href="/sr/field-collections/new" className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700"><Plus className="h-4 w-4" />New field collection</Link>} />
      <Card className="mb-4"><CardBody><p className="text-xs uppercase text-zinc-500">Waiting to be posted</p><p className="mt-1 text-2xl font-semibold text-zinc-900">{pending.count} · {formatBDT(pending.amount)}</p></CardBody></Card>
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Search entry no., reference, customer" />
          <FilterSelect name="status" label="Status" options={[{ value: "PENDING", label: "Pending" }, { value: "POSTED", label: "Posted" }, { value: "CANCELLED", label: "Cancelled" }, { value: "REVERSED", label: "Reversed" }]} />
          {!scope && <FilterSelect name="repId" label="SR / DSR" options={reps.map((r) => ({ value: r.id, label: `${r.name} (${r.code})` }))} />}
          <DateRange />
        </div>
        <Table>
          <THead><tr><Th>Entry</Th><Th>Date</Th><Th>Customer</Th><Th>SR / DSR</Th><Th align="right">Amount</Th><Th>Receipt</Th><Th>Status</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={7}>No field collections match.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td><Link href={`/sr/field-collections/${r.id}`} className="font-mono text-xs text-brand-700 hover:underline">{r.entryNo}</Link></Td>
                <Td className="text-xs">{formatDate(r.date)}</Td>
                <Td className="text-sm">{r.customer.name} <span className="font-mono text-xs text-zinc-500">{r.customer.code}</span></Td>
                <Td className="text-xs">{r.entryRep.employee.name} ({r.entryRep.code})</Td>
                <Td align="right">{formatBDT(r.amount.toString())}</Td>
                <Td className="font-mono text-xs">{r.payment?.receiptNo ?? ""}</Td>
                <Td><SrStatusBadge status={r.status} /></Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/sr/field-collections" />
      </Card>
    </>
  );
}
