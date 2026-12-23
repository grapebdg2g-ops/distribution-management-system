import Link from "next/link";
import { notFound } from "next/navigation";
import { Download } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { customerLedger, listSpecialPrices, openInvoices } from "@/server/modules/customers/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { DateRange } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { formatBDT } from "@/lib/money";
import { dbDateToISO, formatDate, formatDateTime, isValidISODate } from "@/lib/dates";
import { PrintButton } from "../../purchases/purchase-actions";
import { CustomerDialog } from "../customer-dialog";
import { toFormValues } from "../form-values";
import { RemoveSpecialPrice, SpecialPriceDialog } from "./special-prices";
import { customerCollectionState } from "@/server/modules/sales/collections";
import { ApplyCreditButton } from "../../sales/collections/collection-form";
import { assignmentHistory } from "@/server/modules/sr/assignments";
import { scopeOf } from "@/server/modules/sr/scope";
import { AssignRepDialog } from "./assign-rep";

export const metadata = { title: "Customer" };

const SOURCE_LINKS: Record<string, (id: string) => string | null> = {
  SALE: (id) => `/sales/${id}`,
  SALES_RETURN: (id) => `/sales/returns/${id}`,
  CUSTOMER_COLLECTION: (id) => `/sales/collections/${id}`,
};

export default async function CustomerPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("customers", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const scope = scopeOf(auth); // P5-Q5: another rep's customer reads as not found
  const { id } = await params;
  const sp = await searchParams;
  const from = sp.from && isValidISODate(sp.from) ? sp.from : undefined;
  const to = sp.to && isValidISODate(sp.to) ? sp.to : undefined;
  const ledger = await customerLedger(id, from, to, scope).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const c = ledger.customer;
  const [prices, open, collState, history] = await Promise.all([listSpecialPrices(id, scope), openInvoices(id), customerCollectionState(id), assignmentHistory(id, scope)]);
  const canEdit = can(auth, "customers", "EDIT") && !scope;
  const canAssign = can(auth, "sr", "EDIT") && !scope && !c.isWalkIn;
  const bal = Number(c.balance);
  const qs = new URLSearchParams(Object.entries({ from, to }).filter(([, v]) => v) as [string, string][]).toString();
  return (
    <>
      <PageHeader
        title={c.name}
        description={<>{c.code}{c.isWalkIn ? "" : ` · ${c.mobile}`}{c.businessName ? ` · ${c.businessName}` : ""} <Badge tone={c.status === "ACTIVE" ? "green" : "gray"}>{c.status.toLowerCase()}</Badge>{c.isWalkIn && <Badge tone="brand" className="ml-1">walk-in · cash only</Badge>}</>}
        actions={<div className="flex flex-wrap gap-2 print:hidden">
          {canEdit && <CustomerDialog label="Edit" customer={toFormValues(c)} isWalkIn={c.isWalkIn} />}
          {!scope && can(auth, "sales", "CREATE") && c.status === "ACTIVE" && <Link href={`/sales/new?customerId=${c.id}`} className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">New invoice</Link>}
          {!scope && can(auth, "sales", "POST") && !c.isWalkIn && c.status === "ACTIVE" && <Link href={`/sales/collections/new?customerId=${c.id}`} className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">Record collection</Link>}
          {!scope && can(auth, "sales", "POST") && Number(collState.credit) > 0 && collState.open.length > 0 && <ApplyCreditButton customerId={c.id} credit={collState.credit} />}
          {!scope && can(auth, "customers", "EXPORT") && <a href={`/api/v1/customers/${c.id}/ledger/export?${qs}`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"><Download className="h-4 w-4" />CSV</a>}
          {can(auth, "customers", "PRINT") && <PrintButton />}
        </div>}
      />
      <div className="mb-4 grid gap-4 sm:grid-cols-4">
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Current balance</p><p className={`mt-1 text-2xl font-semibold ${bal < 0 ? "text-emerald-700" : "text-zinc-900"}`}>{formatBDT(c.balance)}</p><p className="text-xs text-zinc-500">{bal < 0 ? "Advance / credit held for the customer" : bal > 0 ? "Receivable from customer" : "Settled"}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Credit limit</p><p className="mt-1 text-2xl font-semibold text-zinc-900">{formatBDT(c.creditLimit.toString())}</p><p className="text-xs text-zinc-500">{Number(c.creditLimit) === 0 ? "Cash only" : `Price tier: ${c.defaultTier.toLowerCase()}`}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Open invoices</p><p className="mt-1 text-2xl font-semibold text-zinc-900">{open.length}</p><p className="text-xs text-zinc-500">{c.areaName ?? c.area ? `Area: ${c.areaName ?? c.area}` : "No area"}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Address</p><p className="mt-1 text-sm text-zinc-700">{c.address ?? "—"}</p>{c.email && <p className="text-xs text-zinc-500">{c.email}</p>}{!c.isWalkIn && (c.smsOptOut || c.emailOptOut) && <p className="mt-1 text-xs font-medium text-zinc-600">Opted out: {[c.smsOptOut && "SMS", c.emailOptOut && "e-mail"].filter(Boolean).join(", ")}</p>}</CardBody></Card>
      </div>

      <Card className="mb-4">
        <CardHeader title={<>Statement{from || to ? <span className="ml-2 text-sm font-normal text-zinc-500">{from ? formatDate(from) : "start"} – {to ? formatDate(to) : "today"}</span> : null}</>} action={<div className="print:hidden"><DateRange /></div>} />
        <Table>
          <THead><tr><Th>Date</Th><Th>Entry</Th><Th>Description</Th><Th align="right">Debit (sold)</Th><Th align="right">Credit (paid / returned)</Th><Th align="right">Balance</Th></tr></THead>
          <TBody>
            {from && <tr className="bg-zinc-50"><Td colSpan={5} className="text-xs font-medium">Opening balance on {formatDate(from)}</Td><Td align="right" className="font-medium">{formatBDT(ledger.opening, { symbol: false })}</Td></tr>}
            {ledger.rows.length === 0 && <EmptyRow colSpan={6}>No ledger entries in this period.</EmptyRow>}
            {ledger.rows.map((r) => {
              // A self-service rep opens invoices and collections only (returns are office pages).
              const href = r.sourceId && (!scope || r.source !== "SALES_RETURN") ? SOURCE_LINKS[r.source]?.(r.sourceId) : null;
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

      {open.length > 0 && (
        <Card className="mb-4 print:hidden">
          <CardHeader title="Open invoices" />
          <Table>
            <THead><tr><Th>Invoice</Th><Th>Date</Th><Th align="right">Total</Th><Th align="right">Paid</Th><Th align="right">Returned</Th><Th align="right">Due</Th></tr></THead>
            <TBody>
              {open.map((d) => (
                <tr key={d.id}>
                  <Td className="font-mono text-xs"><Link href={`/sales/${d.id}`} className="hover:text-brand-700 hover:underline">{d.invoiceNo}</Link></Td>
                  <Td>{formatDate(d.date)}</Td>
                  <Td align="right">{formatBDT(d.grandTotal, { symbol: false })}</Td>
                  <Td align="right">{formatBDT(d.paid, { symbol: false })}</Td>
                  <Td align="right">{formatBDT(d.returned, { symbol: false })}</Td>
                  <Td align="right" className="font-medium">{formatBDT(d.due, { symbol: false })}</Td>
                </tr>
              ))}
            </TBody>
          </Table>
        </Card>
      )}

      {!c.isWalkIn && (
        <Card className="mb-4 print:hidden">
          <CardHeader title={<>SR / DSR{c.rep ? <span className="ml-2 text-sm font-normal text-zinc-600">{c.rep.name} ({c.rep.code} · {c.rep.type})</span> : <span className="ml-2 text-sm font-normal text-zinc-500">none assigned</span>}</>}
            action={canAssign && <AssignRepDialog customerId={c.id} customerName={c.name} currentRepId={c.rep?.id ?? null} />} />
          <Table>
            <THead><tr><Th>SR / DSR</Th><Th>From</Th><Th>To</Th><Th>Assigned by / reason</Th><Th>Ended by / reason</Th></tr></THead>
            <TBody>
              {history.length === 0 && <EmptyRow colSpan={5}>No assignment yet. Invoices posted without an SR / DSR carry none and earn no commission.</EmptyRow>}
              {history.map((h) => (
                <tr key={h.id}>
                  <Td>{h.rep.name} <span className="font-mono text-xs text-zinc-500">{h.rep.code}</span> {!h.endedAt && <Badge tone="green">current</Badge>}</Td>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(h.startedAt)}</Td>
                  <Td className="whitespace-nowrap text-xs">{h.endedAt ? formatDateTime(h.endedAt) : "—"}</Td>
                  <Td className="text-xs">{h.startedBy}: {h.startReason}</Td>
                  <Td className="text-xs">{h.endedBy ? `${h.endedBy}: ${h.endReason}` : ""}</Td>
                </tr>
              ))}
            </TBody>
          </Table>
        </Card>
      )}

      <Card className="print:hidden">
        <CardHeader title="Special prices" action={canEdit && <SpecialPriceDialog customerId={c.id} />} />
        <Table>
          <THead><tr><Th>Product</Th><Th align="right">Special price (৳)</Th><Th align="right">Wholesale / Retail (৳)</Th><Th>Valid</Th>{canEdit && <Th align="right">Actions</Th>}</tr></THead>
          <TBody>
            {prices.length === 0 && <EmptyRow colSpan={5}>No special prices. Invoices use the tier price.</EmptyRow>}
            {prices.map((p) => (
              <tr key={p.productId}>
                <Td>{p.name} <span className="font-mono text-xs text-zinc-500">{p.code}</span></Td>
                <Td align="right" className="font-medium">{formatBDT(p.price, { symbol: false })}</Td>
                <Td align="right" className="text-xs text-zinc-500">{formatBDT(p.wholesalePrice, { symbol: false })} / {formatBDT(p.retailPrice, { symbol: false })}</Td>
                <Td className="text-xs">{p.validFrom ? formatDate(p.validFrom) : "always"} – {p.validTo ? formatDate(p.validTo) : "no end"}</Td>
                {canEdit && <Td align="right"><div className="flex justify-end">
                  <SpecialPriceDialog customerId={c.id} initial={{ productId: p.productId, name: p.name, price: p.price, validFrom: p.validFrom ? dbDateToISO(p.validFrom) : "", validTo: p.validTo ? dbDateToISO(p.validTo) : "" }} />
                  <RemoveSpecialPrice customerId={c.id} productId={p.productId} name={p.name} />
                </div></Td>}
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
