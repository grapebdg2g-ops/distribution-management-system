import Link from "next/link";
import { Plus } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { isDraftNo, listPurchases } from "@/server/modules/purchases/service";
import { supplierOptions } from "@/server/modules/suppliers/service";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, SortTh, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { DateRange, FilterSelect, SearchBox } from "@/components/ui/filters";
import { StatusBadge, PaymentBadge } from "./badges";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";

export const metadata = { title: "Purchases" };

export default async function PurchasesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("purchases");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const [{ rows, total }, suppliers] = await Promise.all([
    listPurchases({ ...q, supplierId: params.supplierId, status: params.status, paymentStatus: params.paymentStatus, from: params.from, to: params.to }),
    supplierOptions(),
  ]);
  return (
    <>
      <PageHeader title="Products receive (purchases)" description="Goods received from suppliers. Drafts do not affect stock until posted."
        actions={can(auth, "purchases", "CREATE") && <Link href="/purchases/new" className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700"><Plus className="h-4 w-4" />New purchase</Link>} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Purchase no., supplier invoice, supplier" />
          <FilterSelect name="supplierId" label="Supplier" options={suppliers.map((s) => ({ value: s.id, label: s.companyName }))} />
          <FilterSelect name="status" label="Status" options={[{ value: "DRAFT", label: "Draft" }, { value: "POSTED", label: "Posted" }, { value: "REVERSED", label: "Reversed" }]} />
          <FilterSelect name="paymentStatus" label="Payment" options={[{ value: "UNPAID", label: "Unpaid" }, { value: "PARTIAL", label: "Partly paid" }, { value: "PAID", label: "Paid" }]} />
          <DateRange />
        </div>
        <Table>
          <THead><tr>
            <SortTh label="Date" field="date" params={params} basePath="/purchases" />
            <Th>Purchase no.</Th><Th>Supplier</Th><Th>Invoice</Th><Th align="right">Items</Th>
            <SortTh label="Total (৳)" field="grandTotal" params={params} basePath="/purchases" align="right" />
            <Th align="right">Due (৳)</Th><Th>Status</Th>
          </tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={8}>No purchases match these filters.</EmptyRow>}
            {rows.map((p) => (
              <tr key={p.id}>
                <Td className="whitespace-nowrap">{formatDate(p.date)}</Td>
                <Td><Link href={`/purchases/${p.id}`} className="font-medium text-brand-700 hover:underline">{isDraftNo(p.purchaseNo) ? "Draft" : p.purchaseNo}</Link></Td>
                <Td>{p.supplier.companyName}</Td>
                <Td className="text-xs">{p.supplierInvoiceNo ?? "—"}</Td>
                <Td align="right">{p._count.items}</Td>
                <Td align="right">{formatBDT(p.grandTotal.toString(), { symbol: false })}</Td>
                <Td align="right">{p.due !== null ? formatBDT(p.due, { symbol: false }) : "—"}</Td>
                <Td><div className="flex flex-wrap gap-1"><StatusBadge status={p.status} />{p.status === "POSTED" && <PaymentBadge status={p.paymentStatus} />}</div></Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/purchases" />
      </Card>
    </>
  );
}
