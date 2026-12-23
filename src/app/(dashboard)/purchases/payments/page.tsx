import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listSupplierPayments, moneyAccountOptions } from "@/server/modules/purchases/service";
import { supplierOptions } from "@/server/modules/suppliers/service";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { DateRange, FilterSelect, SearchBox } from "@/components/ui/filters";
import { AttachmentsButton } from "@/components/attachments/attachment-list";
import { attachmentRights, listAttachments } from "@/server/modules/attachments/service";
import { Badge } from "@/components/ui/badge";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { dec } from "@/lib/money";
import { SupplierPaymentDialog } from "./payment-dialog";
import { ReverseDialog } from "../purchase-actions";

export const metadata = { title: "Supplier payments" };

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("purchases");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const [{ rows, total }, suppliers, accounts] = await Promise.all([
    listSupplierPayments({ ...q, supplierId: params.supplierId, from: params.from, to: params.to }), supplierOptions(), moneyAccountOptions(),
  ]);
  const files = await listAttachments(auth, "SUPPLIER_PAYMENT", rows.map((r) => r.id));
  const canReverse = can(auth, "purchases", "APPROVE");
  return (
    <>
      <PageHeader title="Supplier payments" description="Payments are applied to the oldest unpaid purchases; any excess is held as an advance."
        actions={can(auth, "purchases", "POST") && <SupplierPaymentDialog suppliers={suppliers.map((s) => ({ id: s.id, name: `${s.companyName} (${s.code})` }))} accounts={accounts} />} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Payment no., reference, supplier" />
          <FilterSelect name="supplierId" label="Supplier" options={suppliers.map((s) => ({ value: s.id, label: s.companyName }))} />
          <DateRange />
        </div>
        <Table>
          <THead><tr><Th>Date</Th><Th>Payment</Th><Th>Supplier</Th><Th>Account</Th><Th>Applied to</Th><Th align="right">Amount (৳)</Th><Th>Status</Th><Th>Files</Th>{canReverse && <Th align="right">Actions</Th>}</tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={9}>No supplier payments.</EmptyRow>}
            {rows.map((p) => {
              const applied = p.allocations.reduce((a, x) => a.plus(dec(x.amount.toString())), dec(0));
              const advance = dec(p.amount.toString()).minus(applied);
              return (
                <tr key={p.id}>
                  <Td>{formatDate(p.date)}</Td>
                  <Td className="font-mono text-xs">{p.paymentNo}{p.reference && <div className="font-sans text-zinc-500">Ref {p.reference}</div>}</Td>
                  <Td><Link href={`/suppliers/${p.supplierId}`} className="hover:text-brand-700 hover:underline">{p.supplier.companyName}</Link></Td>
                  <Td>{p.moneyAccount.name}</Td>
                  <Td className="text-xs">{p.allocations.map((a) => <div key={a.purchaseId}><Link href={`/purchases/${a.purchaseId}`} className="text-brand-700 hover:underline">{a.purchase.purchaseNo}</Link>: {formatBDT(a.amount.toString(), { symbol: false })}</div>)}{advance.gt(0) && <div>Advance: {formatBDT(advance, { symbol: false })}</div>}</Td>
                  <Td align="right">{formatBDT(p.amount.toString(), { symbol: false })}</Td>
                  <Td><Badge tone={p.status === "POSTED" ? "green" : "red"}>{p.status.toLowerCase()}</Badge></Td>
                  <Td><AttachmentsButton title={`payment ${p.paymentNo}`} entity="SUPPLIER_PAYMENT" entityId={p.id} rows={files.filter((f) => f.entityId === p.id)} {...attachmentRights(auth, "SUPPLIER_PAYMENT", p.status)} /></Td>
                  {canReverse && <Td align="right">{p.status === "POSTED" && <ReverseDialog path={`/api/v1/supplier-payments/${p.id}/reverse`} what={`payment ${p.paymentNo}`} />}</Td>}
                </tr>
              );
            })}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/purchases/payments" />
      </Card>
    </>
  );
}
