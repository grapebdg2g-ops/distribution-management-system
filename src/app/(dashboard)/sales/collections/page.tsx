import Link from "next/link";
import { Download, Plus } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { officeCan, scopeOf } from "@/server/modules/sr/scope";
import { listCollections } from "@/server/modules/sales/collections";
import { moneyAccountOptions } from "@/server/modules/purchases/service";
import { repOptions } from "@/server/modules/sr/service";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { DateRange, FilterSelect, SearchBox } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";

export const metadata = { title: "Collections" };

const FILTERS = ["search", "status", "moneyAccountId", "collectedByRepId", "atSale", "from", "to", "customerId"] as const;

export default async function CollectionsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("sales", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const [{ rows, total }, accounts, reps] = await Promise.all([
    listCollections({ ...q, status: params.status, moneyAccountId: params.moneyAccountId, collectedByRepId: params.collectedByRepId, atSale: params.atSale, from: params.from, to: params.to, customerId: params.customerId }, scopeOf(auth)),
    moneyAccountOptions(), repOptions([], scopeOf(auth)),
  ]);
  const exportQs = new URLSearchParams(FILTERS.flatMap((k) => (params[k] ? [[k, params[k]!]] : []))).toString();
  return (
    <>
      <PageHeader title="Collections" description="Money received from customers, including payments taken at sale. Corrections are made by reversal, never by editing."
        actions={<div className="flex gap-2">
          {officeCan(auth, "sales", "EXPORT") && <a href={`/api/v1/collections/export?${exportQs}`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"><Download className="h-4 w-4" />CSV</a>}
          {officeCan(auth, "sales", "POST") && <Link href="/sales/collections/new" className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700"><Plus className="h-4 w-4" />New collection</Link>}
        </div>} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Receipt, reference, customer" />
          <FilterSelect name="status" label="Status" options={[{ value: "POSTED", label: "Posted" }, { value: "REVERSED", label: "Reversed" }]} />
          <FilterSelect name="atSale" label="Kind" options={[{ value: "0", label: "Collections" }, { value: "1", label: "Paid at sale" }]} />
          <FilterSelect name="moneyAccountId" label="Account" options={accounts.map((a) => ({ value: a.id, label: a.name }))} />
          {reps.length > 0 && <FilterSelect name="collectedByRepId" label="Collected by" options={reps.map((r) => ({ value: r.id, label: r.name }))} />}
          <DateRange />
        </div>
        <Table>
          <THead><tr><Th>Date</Th><Th>Receipt</Th><Th>Customer</Th><Th>Account</Th><Th>Invoices</Th><Th align="right">Amount (৳)</Th><Th align="right">Unallocated (৳)</Th><Th>Status</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={8}>No collections match these filters.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id} className={r.status === "REVERSED" ? "text-zinc-400" : ""}>
                <Td className="whitespace-nowrap">{formatDate(r.date)}</Td>
                <Td><Link href={`/sales/collections/${r.id}`} className="font-medium text-brand-700 hover:underline">{r.receiptNo}</Link>{r.atSale && <div className="text-xs text-zinc-500">at sale</div>}</Td>
                <Td>{r.customer.name}</Td>
                <Td className="text-xs">{r.moneyAccount?.name ?? "SR/DSR (field)"}</Td>
                <Td className="text-xs">{r.allocations.map((a) => a.sale.invoiceNo).join(", ") || "—"}</Td>
                <Td align="right">{formatBDT(r.amount.toString(), { symbol: false })}</Td>
                <Td align="right">{Number(r.unallocated) ? formatBDT(r.unallocated, { symbol: false }) : "—"}</Td>
                <Td><Badge tone={r.status === "POSTED" ? "green" : "red"}>{r.status.toLowerCase()}</Badge></Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/sales/collections" />
      </Card>
    </>
  );
}
