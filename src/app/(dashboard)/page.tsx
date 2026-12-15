import Link from "next/link";
import { Banknote, Scale, ShoppingBag, Users, AlertTriangle } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { getDashboard } from "@/server/modules/dashboard/queries";
import { getSetting } from "@/server/modules/settings/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { SummaryCard, Empty } from "@/components/dashboard/widgets";
import { SalesChart } from "@/components/dashboard/sales-chart";
import { formatBDT, formatNumber, dec } from "@/lib/money";
import { formatDate, isoToDMY } from "@/lib/dates";

export const metadata = { title: "Dashboard" };

const SOURCE_LABEL: Record<string, string> = {
  OPENING_BALANCE: "Opening balance", PURCHASE: "Purchase", PURCHASE_RETURN: "Purchase return", SUPPLIER_PAYMENT: "Supplier payment",
  SALE: "Sale", SALES_RETURN: "Sales return", CUSTOMER_COLLECTION: "Collection", STOCK_ADJUSTMENT: "Stock adjustment",
  EXPENSE: "Expense", INCOME: "Income", VOUCHER: "Voucher", COMMISSION: "Commission", SR_SETTLEMENT: "SR settlement", REVERSAL: "Reversal",
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export default async function DashboardPage() {
  const { auth, allowed } = await pageAccess("dashboard");
  if (!allowed) return <AccessDenied />;
  const [d, style] = await Promise.all([getDashboard(), getSetting("general.numberFormat")]);
  const money = (v: string) => formatBDT(v, { style });
  const seeSales = can(auth, "sales", "VIEW");
  const seeAccounts = can(auth, "accounting", "VIEW");
  const seeStock = can(auth, "stock", "VIEW");

  const profileRows = [
    can(auth, "customers", "VIEW") && { label: "Total Retailers & Dealers", value: formatNumber(d.profile.retailers, 0) },
    can(auth, "suppliers", "VIEW") && { label: "Total Suppliers", value: formatNumber(d.profile.suppliers, 0) },
    can(auth, "staff", "VIEW") && { label: "Total Staff", value: formatNumber(d.profile.staff, 0) },
  ].filter(Boolean) as { label: string; value: string }[];

  const target = dec(d.progress.target);
  const benchmark = target.gt(0) ? target : dec(d.progress.previousMonthToDate);
  const pct = benchmark.gt(0) ? Math.min(100, dec(d.progress.monthToDate).div(benchmark).times(100).toNumber()) : 0;

  return (
    <>
      <PageHeader title="Dashboard" description={`Business overview for ${isoToDMY(d.today)} · all figures from posted records`} />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {profileRows.length > 0 && <SummaryCard title="Profile" icon={<Users className="h-4 w-4" />} rows={profileRows} />}
        {seeSales && (
          <SummaryCard title="Sales Today" icon={<ShoppingBag className="h-4 w-4" />} accent="emerald" rows={[
            { label: "Total Sales", value: money(d.salesToday.total), sub: `${d.salesToday.invoices} invoice(s)`, strong: true },
            { label: "Cash Sales", value: money(d.salesToday.cash) },
            { label: "Credit Sales", value: money(d.salesToday.credit) },
            { label: "Due Sales", value: money(d.salesToday.due), sub: `Outstanding ${money(d.salesToday.dueOutstanding)}` },
          ]} />
        )}
        {seeAccounts && (
          <SummaryCard title="Cash Transactions Today" icon={<Banknote className="h-4 w-4" />} accent="sky" rows={[
            { label: "Cash Received", value: money(d.cashToday.received) },
            { label: "Cash Payment", value: money(d.cashToday.paid) },
            { label: "Cash Balance", value: money(d.cashToday.balance), sub: "All cash, bank & mobile accounts", strong: true },
          ]} />
        )}
        {seeAccounts && (
          <SummaryCard title="Overall Balance" icon={<Scale className="h-4 w-4" />} accent="amber" rows={[
            { label: "Supplier Dues", value: money(d.overall.supplierDues), sub: dec(d.overall.supplierAdvances).gt(0) ? `Advances paid ${money(d.overall.supplierAdvances)}` : undefined },
            { label: "Retailer Dues", value: money(d.overall.customerDues), sub: dec(d.overall.customerAdvances).gt(0) ? `Customer advances ${money(d.overall.customerAdvances)}` : undefined },
            { label: "SR & DSR Balance", value: money(d.overall.srBalance), sub: dec(d.overall.commissionPayable).gt(0) ? `Commission payable ${money(d.overall.commissionPayable)}` : "Field cash not yet deposited" },
          ]} />
        )}
      </div>

      {seeSales && (
        <div className="mt-4 grid gap-4 xl:grid-cols-2">
          <Card>
            <CardHeader title="Daily Sales — last 30 days" />
            <CardBody>
              <SalesChart
                xLabel="Date" numberStyle={style} emptyText="No posted sales in the last 30 days"
                data={d.dailySales.map((r) => ({ label: `${r.day.slice(8, 10)}/${r.day.slice(5, 7)}`, tooltipLabel: isoToDMY(r.day), value: r.total }))}
              />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Monthly Sales — last 12 months" />
            <CardBody>
              <SalesChart
                xLabel="Month" numberStyle={style} emptyText="No posted sales in the last 12 months"
                data={d.monthlySales.map((r) => ({ label: MONTHS[Number(r.month.slice(5, 7)) - 1], tooltipLabel: `${MONTHS[Number(r.month.slice(5, 7)) - 1]} ${r.month.slice(0, 4)}`, value: r.total }))}
              />
            </CardBody>
          </Card>
        </div>
      )}

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        {seeSales && (
          <Card>
            <CardHeader title="Sales Progress — this month" />
            <CardBody className="space-y-4">
              <div>
                <p className="text-xs text-zinc-500">Month to date</p>
                <p className="num text-2xl font-semibold text-zinc-900">{money(d.progress.monthToDate)}</p>
              </div>
              <div>
                <div className="mb-1 flex justify-between text-xs text-zinc-600">
                  <span>{target.gt(0) ? "Against sales target" : "Against same period last month"}</span>
                  <span className="num">{benchmark.gt(0) ? `${pct.toFixed(0)}%` : "—"}</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-zinc-100" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
                  <div className="h-full rounded-full bg-brand-700" style={{ width: `${pct}%` }} />
                </div>
                <p className="num mt-1 text-xs text-zinc-500">{target.gt(0) ? `Target ${money(d.progress.target)}` : `Last month to date ${money(d.progress.previousMonthToDate)}`}</p>
              </div>
              <div className="flex justify-between border-t border-zinc-100 pt-3 text-sm">
                <span className="text-zinc-600">Collections this month</span>
                <span className="num font-semibold">{money(d.progress.collectionsMonthToDate)}</span>
              </div>
            </CardBody>
          </Card>
        )}
        {seeAccounts && (
          <Card>
            <CardHeader title="Account Balance" />
            <CardBody className="p-0">
              {d.accountBalances.length === 0 ? <Empty>No money accounts</Empty> : (
                <ul className="divide-y divide-zinc-100">
                  {d.accountBalances.map((a) => (
                    <li key={a.id} className="flex items-center justify-between px-4 py-2.5 text-sm">
                      <span className="flex items-center gap-2">{a.name}<Badge tone="gray">{a.kind.replace("_", " ").toLowerCase()}</Badge></span>
                      <span className={`num font-semibold ${dec(a.balance).isNegative() ? "text-red-600" : "text-zinc-900"}`}>{money(a.balance)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>
        )}
        {seeStock && (
          <Card>
            <CardHeader title="Low Stock Alerts" icon={<AlertTriangle className="h-4 w-4 text-amber-600" />} action={d.lowStock.total > 0 ? <Badge tone="amber">{d.lowStock.total} item(s)</Badge> : undefined} />
            <CardBody className="p-0">
              {d.lowStock.rows.length === 0 ? <Empty>No products are at or below their minimum stock.</Empty> : (
                <ul className="divide-y divide-zinc-100">
                  {d.lowStock.rows.map((p) => (
                    <li key={p.id} className="flex items-center justify-between px-4 py-2.5 text-sm">
                      <span><span className="font-medium text-zinc-900">{p.name}</span> <span className="text-xs text-zinc-500">{p.code}</span></span>
                      <span className="num text-right text-xs"><span className="font-semibold text-amber-700">{formatNumber(p.qty, 0)} {p.unit}</span><span className="block text-zinc-500">min {formatNumber(p.minStock, 0)}</span></span>
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>
        )}
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        {seeAccounts && (
          <Card>
            <CardHeader title="Recent Transactions" />
            <CardBody className="p-0">
              {d.recentTransactions.length === 0 ? <Empty>No transactions have been posted yet.</Empty> : (
                <ul className="divide-y divide-zinc-100">
                  {d.recentTransactions.map((t) => (
                    <li key={t.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-zinc-900">{t.narration}</span>
                        <span className="text-xs text-zinc-500">{t.entryNo} · {formatDate(t.date)} · {SOURCE_LABEL[t.source] ?? t.source}{t.status === "REVERSED" && " · reversed"}</span>
                      </span>
                      <span className="num shrink-0 font-semibold">{money(t.amount)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>
        )}
        {seeSales && (
          <Card>
            <CardHeader title="Recent Sales" />
            <CardBody className="p-0">
              {d.recentSales.length === 0 ? <Empty>No sales have been posted yet.</Empty> : (
                <ul className="divide-y divide-zinc-100">
                  {d.recentSales.map((s) => (
                    <li key={s.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-zinc-900">{s.customer}</span>
                        <span className="text-xs text-zinc-500">{s.invoiceNo} · {formatDate(s.date)} · {s.channel === "WHOLESALE" ? "Wholesale" : "Retail"}</span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="num block font-semibold">{money(s.total)}</span>
                        <Badge tone={s.paymentStatus === "PAID" ? "green" : s.paymentStatus === "PARTIAL" ? "amber" : "red"}>{s.paymentStatus.toLowerCase()}</Badge>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>
        )}
        {seeSales && (
          <Card>
            <CardHeader title="Top Selling Products — this month" />
            <CardBody className="p-0">
              {d.topProducts.length === 0 ? <Empty>No product sales this month.</Empty> : (
                <ol className="divide-y divide-zinc-100">
                  {d.topProducts.map((p, i) => (
                    <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                      <span className="flex items-center gap-3"><span className="num w-5 text-zinc-400">{i + 1}</span><span><span className="font-medium">{p.name}</span> <span className="text-xs text-zinc-500">{p.code}</span></span></span>
                      <span className="num text-right"><span className="block font-semibold">{money(p.amount)}</span><span className="text-xs text-zinc-500">qty {formatNumber(p.qty, 0)}</span></span>
                    </li>
                  ))}
                </ol>
              )}
            </CardBody>
          </Card>
        )}
        {seeSales && (
          <Card>
            <CardHeader title="Top Retailers — this month" />
            <CardBody className="p-0">
              {d.topRetailers.length === 0 ? <Empty>No customer sales this month.</Empty> : (
                <ol className="divide-y divide-zinc-100">
                  {d.topRetailers.map((c, i) => (
                    <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                      <span className="flex items-center gap-3"><span className="num w-5 text-zinc-400">{i + 1}</span><span><span className="font-medium">{c.name}</span> <span className="text-xs text-zinc-500">{c.code}</span></span></span>
                      <span className="num text-right"><span className="block font-semibold">{money(c.amount)}</span><span className="text-xs text-zinc-500">{c.invoices} invoice(s)</span></span>
                    </li>
                  ))}
                </ol>
              )}
            </CardBody>
          </Card>
        )}
      </div>
      {!seeSales && !seeAccounts && !seeStock && profileRows.length === 0 && (
        <Card className="mt-4"><CardBody><p className="text-sm text-zinc-600">Your role has no dashboard widgets. Use the menu to open your modules, or see <Link className="text-brand-700 underline" href="/profile">your profile</Link>.</p></CardBody></Card>
      )}
    </>
  );
}
