import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { supplierLedger, supplierOptions } from "@/server/modules/suppliers/service";
import { moneyAccountOptions } from "@/server/modules/purchases/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { DateRange } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { formatBDT } from "@/lib/money";
import { formatDate, isValidISODate } from "@/lib/dates";
import { SupplierDialog } from "../supplier-dialog";
import { SupplierPaymentDialog } from "../../purchases/payments/payment-dialog";

export const metadata = { title: "Supplier ledger" };

const SOURCE_LINKS: Record<string, (id: string) => string | null> = {
  PURCHASE: (id) => `/purchases/${id}`,
  PURCHASE_RETURN: (id) => `/purchases/returns/${id}`,
  SUPPLIER_PAYMENT: () => `/purchases/payments`,
};

export default async function SupplierPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("suppliers");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const sp = await searchParams;
  const from = sp.from && isValidISODate(sp.from) ? sp.from : undefined;
  const to = sp.to && isValidISODate(sp.to) ? sp.to : undefined;
  const ledger = await supplierLedger(id, from, to).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const s = ledger.supplier;
  const canPay = can(auth, "purchases", "POST");
  const [suppliers, accounts] = canPay ? await Promise.all([supplierOptions(), moneyAccountOptions()]) : [[], []];
  const bal = Number(ledger.closing);
  return (
    <>
      <PageHeader
        title={s.companyName}
        description={<>{s.code} · {s.mobile}{s.contactPerson ? ` · ${s.contactPerson}` : ""} <Badge tone={s.status === "ACTIVE" ? "green" : "gray"}>{s.status.toLowerCase()}</Badge></>}
        actions={<>
          {can(auth, "suppliers", "EDIT") && <SupplierDialog label="Edit" supplier={{ id: s.id, code: s.code, companyName: s.companyName, contactPerson: s.contactPerson ?? "", mobile: s.mobile, email: s.email ?? "", address: s.address ?? "", status: s.status }} />}
          {can(auth, "purchases", "CREATE") && <Link href={`/purchases/new?supplierId=${s.id}`} className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">New purchase</Link>}
          {canPay && <SupplierPaymentDialog suppliers={suppliers.map((o) => ({ id: o.id, name: `${o.companyName} (${o.code})` }))} accounts={accounts} supplierId={s.id} />}
        </>}
      />
      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Current balance</p><p className={`mt-1 text-2xl font-semibold ${bal < 0 ? "text-emerald-700" : "text-zinc-900"}`}>{formatBDT(s.balance)}</p><p className="text-xs text-zinc-500">{Number(s.balance) < 0 ? "Advance paid to supplier" : Number(s.balance) > 0 ? "Payable to supplier" : "Settled"}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Address</p><p className="mt-1 text-sm text-zinc-700">{s.address ?? "—"}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Email</p><p className="mt-1 text-sm text-zinc-700">{s.email ?? "—"}</p></CardBody></Card>
      </div>
      <Card>
        <CardHeader title="Ledger" action={<DateRange />} />
        <Table>
          <THead><tr><Th>Date</Th><Th>Entry</Th><Th>Description</Th><Th align="right">Debit (paid / returned)</Th><Th align="right">Credit (purchased)</Th><Th align="right">Balance</Th></tr></THead>
          <TBody>
            {from && <tr className="bg-zinc-50"><Td colSpan={5} className="text-xs font-medium">Opening balance on {formatDate(from)}</Td><Td align="right" className="font-medium">{formatBDT(ledger.opening, { symbol: false })}</Td></tr>}
            {ledger.rows.length === 0 && <EmptyRow colSpan={6}>No ledger entries in this period.</EmptyRow>}
            {ledger.rows.map((r) => {
              const href = r.sourceId ? SOURCE_LINKS[r.source]?.(r.sourceId) : null;
              return (
                <tr key={r.id}>
                  <Td className="whitespace-nowrap">{formatDate(r.date)}</Td>
                  <Td className="font-mono text-xs">{r.entryNo}</Td>
                  <Td className="text-sm">{href ? <Link href={href} className="hover:text-brand-700 hover:underline">{r.narration}</Link> : r.narration}</Td>
                  <Td align="right">{Number(r.debit) ? formatBDT(r.debit, { symbol: false }) : ""}</Td>
                  <Td align="right">{Number(r.credit) ? formatBDT(r.credit, { symbol: false }) : ""}</Td>
                  <Td align="right" className="font-medium">{formatBDT(r.balance, { symbol: false })}</Td>
                </tr>
              );
            })}
            <tr className="bg-zinc-50"><Td colSpan={5} className="text-xs font-semibold">Closing balance</Td><Td align="right" className="font-semibold">{formatBDT(ledger.closing, { symbol: false })}</Td></tr>
          </TBody>
        </Table>
      </Card>
    </>
  );
}
