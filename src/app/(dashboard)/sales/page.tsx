import Link from "next/link";
import { Download, Plus } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { officeCan, scopeOf } from "@/server/modules/sr/scope";
import { isDraftNo, listSales } from "@/server/modules/sales/service";
import { repOptions } from "@/server/modules/sr/service";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, SortTh, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { DateRange, FilterSelect, SearchBox } from "@/components/ui/filters";
import { DeliveryBadge, PaymentBadge, StatusBadge } from "./badges";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";

export const metadata = { title: "Sales invoices" };

const FILTERS = ["search", "status", "channel", "salesRepId", "paymentStatus", "deliveryStatus", "from", "to", "customerId"] as const;

export default async function SalesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("sales", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const filter = { status: params.status, channel: params.channel, salesRepId: params.salesRepId, paymentStatus: params.paymentStatus, deliveryStatus: params.deliveryStatus, from: params.from, to: params.to, customerId: params.customerId };
  const [{ rows, total }, reps] = await Promise.all([listSales({ ...q, ...filter }, scopeOf(auth)), repOptions([], scopeOf(auth))]);
  const exportQs = new URLSearchParams(FILTERS.flatMap((k) => (params[k] ? [[k, params[k]!]] : []))).toString();
  return (
    <>
      <PageHeader title="Sales invoices" description="Drafts have no effect on stock or accounts until posted. Posted invoices are corrected by a return or a reversal, never edited."
        actions={<div className="flex gap-2">
          {officeCan(auth, "sales", "EXPORT") && <a href={`/api/v1/sales/export?${exportQs}`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"><Download className="h-4 w-4" />CSV</a>}
          {officeCan(auth, "sales", "CREATE") && <Link href="/sales/new" className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700"><Plus className="h-4 w-4" />New invoice</Link>}
        </div>} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Invoice no., customer, mobile" />
          <FilterSelect name="status" label="Status" options={[{ value: "DRAFT", label: "Draft" }, { value: "POSTED", label: "Posted" }, { value: "REVERSED", label: "Reversed" }]} />
          <FilterSelect name="channel" label="Price list" options={[{ value: "WHOLESALE", label: "Wholesale" }, { value: "RETAIL", label: "Retail" }]} />
          <FilterSelect name="paymentStatus" label="Payment" options={[{ value: "UNPAID", label: "Unpaid" }, { value: "PARTIAL", label: "Partly paid" }, { value: "PAID", label: "Paid" }]} />
          <FilterSelect name="deliveryStatus" label="Delivery" options={["PENDING", "PACKED", "DISPATCHED", "DELIVERED"].map((s) => ({ value: s, label: s[0] + s.slice(1).toLowerCase() }))} />
          {reps.length > 0 && <FilterSelect name="salesRepId" label="SR / DSR" options={reps.map((r) => ({ value: r.id, label: r.name }))} />}
          <DateRange />
        </div>
        <Table>
          <THead><tr>
            <SortTh label="Date" field="date" params={params} basePath="/sales" />
            <Th>Invoice</Th><Th>Customer</Th><Th>SR / DSR</Th>
            <Th align="right">Total (৳)</Th><Th align="right">Due (৳)</Th><Th>Status</Th>
          </tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={7}>No invoices match these filters.</EmptyRow>}
            {rows.map((s) => (
              <tr key={s.id}>
                <Td className="whitespace-nowrap">{formatDate(s.date)}</Td>
                <Td><Link href={`/sales/${s.id}`} className="font-medium text-brand-700 hover:underline">{isDraftNo(s.invoiceNo) ? "Draft" : s.invoiceNo}</Link></Td>
                <Td>{s.customer.name}<div className="text-xs text-zinc-500">{s.channel.toLowerCase()}</div></Td>
                <Td className="text-xs">{s.salesRep?.employee.name ?? "—"}</Td>
                <Td align="right">{formatBDT(s.grandTotal.toString(), { symbol: false })}</Td>
                <Td align="right">{s.due !== null ? formatBDT(s.due, { symbol: false }) : "—"}</Td>
                <Td><div className="flex flex-wrap gap-1"><StatusBadge status={s.status} />{s.status === "POSTED" && <><PaymentBadge status={s.paymentStatus} /><DeliveryBadge status={s.deliveryStatus} /></>}</div></Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/sales" />
      </Card>
    </>
  );
}
