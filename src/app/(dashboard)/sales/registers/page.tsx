import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { collectionsRegister, grossProfitRegister, REGISTER_TABS, returnsRegister, salesRegister, settlementText, type RegisterTab } from "@/server/modules/sales/registers";
import { allReps } from "@/server/modules/sr/service";
import { getCompany } from "@/server/modules/settings/service";
import { registerQuery } from "@/server/http/register-query";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { ExportLinks } from "@/components/ui/export-links";
import { Card } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { DateRange, FilterSelect, SearchBox } from "@/components/ui/filters";
import { formatBDT } from "@/lib/money";
import { formatDate, monthStartISO, todayISO } from "@/lib/dates";
import { PrintButton } from "../../purchases/purchase-actions";

export const metadata = { title: "Sales registers" };

const m = (v: string) => formatBDT(v, { symbol: false });
const d = (x: Date) => formatDate(x.toISOString().slice(0, 10));

export default async function RegistersPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("sales");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const parsed = registerQuery.safeParse(params);
  const q = parsed.success ? parsed.data : registerQuery.parse({});
  const to = q.to ?? todayISO();
  const from = q.from ?? monthStartISO(to);
  const f = { ...q, from, to };
  const profitAllowed = can(auth, "reports", "VIEW");
  const tab: RegisterTab = q.tab === "profit" && !profitAllowed ? "sales" : q.tab;
  const [company, reps] = await Promise.all([getCompany(), allReps()]);
  const qs = (extra: Record<string, string>) => new URLSearchParams(Object.entries({ ...params, ...extra }).filter(([, v]) => v) as [string, string][]).toString();
  const data = tab === "sales" ? { tab, ...(await salesRegister(f)) } : tab === "collections" ? { tab, ...(await collectionsRegister(f)) } : tab === "returns" ? { tab, ...(await returnsRegister(f)) } : { tab, ...(await grossProfitRegister(f)) };
  const exportAllowed = can(auth, "sales", "EXPORT") && (tab !== "profit" || can(auth, "reports", "EXPORT"));

  return (
    <>
      <div className="hidden print:mb-3 print:block">
        <p className="text-lg font-semibold">{company.name}</p>
        <p className="text-sm">{REGISTER_TABS[tab]} register · {formatDate(from)} to {formatDate(to)}</p>
      </div>
      <PageHeader title="Sales registers" description="Posted documents for a period. Download as Excel, PDF or CSV, or print."
        actions={<div className="flex flex-wrap gap-2 print:hidden">
          {exportAllowed && <ExportLinks href={`/api/v1/sales/registers/export?${qs({ tab, from, to })}`} rows={data.rows.length} />}
          <PrintButton />
        </div>} />
      <nav className="mb-3 flex flex-wrap gap-1 print:hidden" aria-label="Registers">
        {(Object.keys(REGISTER_TABS) as RegisterTab[]).filter((t) => t !== "profit" || profitAllowed).map((t) => (
          <Link key={t} href={`/sales/registers?${qs({ tab: t })}`} aria-current={t === tab ? "page" : undefined}
            className={`rounded-lg px-3 py-2 text-sm font-medium ${t === tab ? "bg-brand-600 text-white" : "bg-white text-zinc-700 ring-1 ring-zinc-200 hover:bg-zinc-50"}`}>{REGISTER_TABS[t]}</Link>
        ))}
        {can(auth, "customers", "VIEW") && <Link href="/customers/dues" className="rounded-lg bg-white px-3 py-2 text-sm font-medium text-zinc-700 ring-1 ring-zinc-200 hover:bg-zinc-50">Customer dues</Link>}
      </nav>
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3 print:hidden">
          <DateRange />
          <SearchBox placeholder="Number or customer" />
          {tab !== "collections" && tab !== "returns" && <FilterSelect name="channel" label="Channel" options={[{ value: "WHOLESALE", label: "Wholesale" }, { value: "RETAIL", label: "Retail" }]} />}
          <FilterSelect name="salesRepId" label="SR / DSR" options={reps.map((r) => ({ value: r.id, label: r.name }))} />
        </div>
        {data.tab === "sales" && <SalesTable data={data} />}
        {data.tab === "collections" && <CollectionsTable data={data} />}
        {data.tab === "returns" && <ReturnsTable data={data} />}
        {data.tab === "profit" && <ProfitTable data={data} />}
      </Card>
    </>
  );
}

const Truncated = ({ on }: { on: boolean }) => (on ? <Alert tone="warning" className="m-3">Only the first 5,000 rows are shown. Narrow the dates.</Alert> : null);

function SalesTable({ data: { rows, totals, truncated } }: { data: Awaited<ReturnType<typeof salesRegister>> }) {
  return (<>
    <Truncated on={truncated} />
    <Table>
      <THead><tr><Th>Date</Th><Th>Invoice</Th><Th>Customer</Th><Th>Channel</Th><Th>SR / DSR</Th><Th align="right">Gross</Th><Th align="right">Discounts</Th><Th align="right">VAT</Th><Th align="right">Delivery</Th><Th align="right">Round-off</Th><Th align="right">Total</Th><Th align="right">Paid at sale</Th></tr></THead>
      <TBody>
        {rows.length === 0 && <EmptyRow colSpan={12}>No posted invoices in this period.</EmptyRow>}
        {rows.map((r) => (
          <tr key={r.id} className={r.status === "REVERSED" ? "text-zinc-400 line-through" : undefined}>
            <Td>{d(r.date)}</Td><Td><Link href={`/sales/${r.id}`} className="text-brand-700 hover:underline">{r.invoiceNo}</Link></Td><Td>{r.customer}</Td>
            <Td className="text-xs">{r.channel.toLowerCase()}</Td><Td className="text-xs">{r.rep ?? "—"}</Td>
            <Td align="right">{m(r.gross)}</Td><Td align="right">{m(String(Number(r.itemDiscount) + Number(r.invoiceDiscount)))}</Td><Td align="right">{m(r.vat)}</Td>
            <Td align="right">{m(r.delivery)}</Td><Td align="right">{m(r.roundOff)}</Td><Td align="right">{m(r.total)}</Td><Td align="right">{m(r.paidAtSale)}</Td>
          </tr>
        ))}
        {rows.length > 0 && <tr className="bg-zinc-50 font-semibold"><Td colSpan={5}>Total ({totals.invoices} posted invoices; reversed ones struck through)</Td><Td align="right">{m(totals.gross)}</Td>
          <Td align="right">{m((Number(totals.itemDiscount) + Number(totals.invoiceDiscount)).toFixed(2))}</Td><Td align="right">{m(totals.vat)}</Td><Td align="right">{m(totals.delivery)}</Td><Td align="right">{m(totals.roundOff)}</Td><Td align="right">{m(totals.total)}</Td><Td align="right">{m(totals.paidAtSale)}</Td></tr>}
      </TBody>
    </Table>
  </>);
}

function CollectionsTable({ data: { rows, totals, truncated } }: { data: Awaited<ReturnType<typeof collectionsRegister>> }) {
  return (<>
    <Truncated on={truncated} />
    <Table>
      <THead><tr><Th>Date</Th><Th>Receipt</Th><Th>Customer</Th><Th>Account</Th><Th>Collected by</Th><Th>Reference</Th><Th>At sale of</Th><Th align="right">Amount</Th></tr></THead>
      <TBody>
        {rows.length === 0 && <EmptyRow colSpan={8}>No collections in this period.</EmptyRow>}
        {rows.map((r) => (
          <tr key={r.id} className={r.status !== "POSTED" ? "text-zinc-400 line-through" : undefined}>
            <Td>{d(r.date)}</Td><Td><Link href={`/sales/collections/${r.id}`} className="text-brand-700 hover:underline">{r.receiptNo}</Link></Td><Td>{r.customer}</Td><Td className="text-xs">{r.account}</Td>
            <Td className="text-xs">{r.rep ?? "—"}</Td><Td className="text-xs">{r.reference ?? ""}</Td><Td className="text-xs">{r.atSale ?? "—"}</Td><Td align="right">{m(r.amount)}</Td>
          </tr>
        ))}
        {rows.length > 0 && <tr className="bg-zinc-50 font-semibold"><Td colSpan={7}>Total ({totals.receipts} receipts: at sale ৳ {m(totals.atSale)}, later ৳ {m(totals.later)}; reversed ones struck through)</Td><Td align="right">{m(totals.amount)}</Td></tr>}
      </TBody>
    </Table>
  </>);
}

function ReturnsTable({ data: { rows, totals, truncated } }: { data: Awaited<ReturnType<typeof returnsRegister>> }) {
  return (<>
    <Truncated on={truncated} />
    <Table>
      <THead><tr><Th>Date</Th><Th>Return</Th><Th>Invoice</Th><Th>Customer</Th><Th>Goods</Th><Th>Settlement</Th><Th align="right">Credit</Th><Th align="right">Cost</Th></tr></THead>
      <TBody>
        {rows.length === 0 && <EmptyRow colSpan={8}>No posted returns in this period.</EmptyRow>}
        {rows.map((r) => (
          <tr key={r.id}>
            <Td>{d(r.date)}</Td><Td><Link href={`/sales/returns/${r.id}`} className="text-brand-700 hover:underline">{r.returnNo}</Link></Td>
            <Td className="text-xs">{r.saleId ? <Link href={`/sales/${r.saleId}`} className="hover:underline">{r.invoiceNo}</Link> : "—"}</Td><Td>{r.customer}</Td>
            <Td className="text-xs">{r.restock ? "Back to stock" : "Damaged"}</Td><Td className="text-xs">{settlementText(r, m)}</Td>
            <Td align="right">{m(r.credit)}</Td><Td align="right">{m(r.cost)}</Td>
          </tr>
        ))}
        {rows.length > 0 && <tr className="bg-zinc-50 font-semibold"><Td colSpan={6}>Total ({totals.returns} returns: credited ৳ {m(totals.credited)}, refunded ৳ {m(totals.refunded)}{Number(totals.roundOff) > 0 ? `, round-off reversed ৳ ${m(totals.roundOff)}` : ""})</Td><Td align="right">{m(totals.credit)}</Td><Td align="right">{m(totals.cost)}</Td></tr>}
      </TBody>
    </Table>
  </>);
}

function ProfitTable({ data: { rows, totals, truncated } }: { data: Awaited<ReturnType<typeof grossProfitRegister>> }) {
  return (<>
    <Truncated on={truncated} />
    <p className="px-3 pt-3 text-xs text-zinc-500">Net sales are line totals less the invoice discount (VAT, delivery charge and round-off excluded). Cost of sale comes from the stock ledger. Returns reduce sales at the credited value; goods returned to stock give back their cost, damaged returns do not.</p>
    <Table>
      <THead><tr><Th>Date</Th><Th>Invoice</Th><Th>Customer</Th><Th align="right">Net sales</Th><Th align="right">Cost of sale</Th><Th align="right">Returns</Th><Th align="right">Cost returned</Th><Th align="right">Gross profit</Th><Th align="right">Margin</Th></tr></THead>
      <TBody>
        {rows.length === 0 && <EmptyRow colSpan={9}>No posted invoices in this period.</EmptyRow>}
        {rows.map((r) => (
          <tr key={r.id}>
            <Td>{d(r.date)}</Td><Td><Link href={`/sales/${r.id}`} className="text-brand-700 hover:underline">{r.invoiceNo}</Link></Td><Td>{r.customer}</Td>
            <Td align="right">{m(r.netSales)}</Td><Td align="right">{m(r.cogs)}</Td><Td align="right">{m(r.returns)}</Td><Td align="right">{m(r.returnedCost)}</Td>
            <Td align="right" className={Number(r.profit) < 0 ? "text-red-600" : undefined}>{m(r.profit)}</Td><Td align="right">{r.margin !== null ? `${r.margin}%` : "—"}</Td>
          </tr>
        ))}
        {rows.length > 0 && <tr className="bg-zinc-50 font-semibold"><Td colSpan={3}>Total ({totals.invoices} invoices)</Td><Td align="right">{m(totals.netSales)}</Td><Td align="right">{m(totals.cogs)}</Td><Td align="right">{m(totals.returns)}</Td><Td align="right">{m(totals.returnedCost)}</Td><Td align="right">{m(totals.profit)}</Td><Td align="right">{totals.margin !== null ? `${totals.margin}%` : "—"}</Td></tr>}
      </TBody>
    </Table>
  </>);
}
