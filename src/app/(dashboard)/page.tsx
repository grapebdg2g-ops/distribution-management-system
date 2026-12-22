import Link from "next/link";
import { Banknote, Scale, ShoppingBag, Users, AlertTriangle, Receipt, TrendingUp, ClipboardCheck, UserCheck } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { getDashboard } from "@/server/modules/dashboard/queries";
import { getSetting } from "@/server/modules/settings/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { SummaryCard, Empty } from "@/components/dashboard/widgets";
import { SrFigures } from "@/components/dashboard/sr-figures";
import { SalesChart } from "@/components/dashboard/sales-chart";
import { formatBDT, formatNumber, dec } from "@/lib/money";
import { formatDate, formatDateTime, isoToDMY } from "@/lib/dates";

export const metadata = { title: "Dashboard" };

const SOURCE_LABEL: Record<string, string> = {
  OPENING_BALANCE: "Opening balance", PURCHASE: "Purchase", PURCHASE_RETURN: "Purchase return", SUPPLIER_PAYMENT: "Supplier payment",
  SALE: "Sale", SALES_RETURN: "Sales return", CUSTOMER_COLLECTION: "Collection", STOCK_ADJUSTMENT: "Stock adjustment",
  EXPENSE: "Expense", INCOME: "Income", VOUCHER: "Voucher", COMMISSION: "Commission", SR_SETTLEMENT: "SR settlement", REVERSAL: "Reversal",
  SALARY: "Salary sheet", SALARY_PAYMENT: "Salary payment",
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export default async function DashboardPage() {
  const { auth, allowed } = await pageAccess("dashboard", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const [d, style] = await Promise.all([getDashboard(auth), getSetting("general.numberFormat")]);
  const money = (v: string) => formatBDT(v, { style });
  if (d.selfService) {
    // P5-Q5: an SR self-service account sees only its own figures.
    const me = d.selfService;
    return (
      <>
        <PageHeader title="Dashboard" description={`${me.repName} (${me.repCode}) · ${isoToDMY(d.today)} · your assigned customers only`} />
        <div className="grid gap-4 sm:grid-cols-3">
          <SummaryCard title="My customers" icon={<Users className="h-4 w-4" />} rows={[{ label: "Assigned to you", value: formatNumber(me.customers, 0), strong: true }]} />
          <SummaryCard title="My open orders" icon={<ShoppingBag className="h-4 w-4" />} accent="emerald" rows={[{ label: "Draft, confirmed or part-invoiced", value: formatNumber(me.openOrders, 0), strong: true }]} />
          <SummaryCard title="Dues of my customers" icon={<Scale className="h-4 w-4" />} accent="sky" rows={[{ label: "Outstanding on posted invoices", value: money(me.dueOutstanding), strong: true }]} />
        </div>
        {me.own && (
          <SrFigures title="My field cash, commission and targets — this month" money={money} fieldCash={me.own.fieldCash} commissionPayable={me.own.commissionPayable} targets={me.own.targets} own />
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <Link href="/customers" className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">My customers</Link>
          <Link href="/orders" className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">My orders</Link>
          <Link href="/customers/dues" className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">Due list</Link>
        </div>
      </>
    );
  }
  // Each section is null unless the user's role may see it (computed on the server, see getDashboard).
  const { salesToday, cashToday, overall, dailySales, monthlySales, progress, accountBalances, recentTransactions, recentSales, topProducts, topRetailers, lowStock, expensesToday, profitMonthToDate: pl, pendingApprovals, srMonth } = d;
  const seeSales = !!salesToday, seeAccounts = !!cashToday, seeStock = !!lowStock;

  const profileRows = [
    d.profile.retailers !== null && { label: "Total Retailers & Dealers", value: formatNumber(d.profile.retailers, 0) },
    d.profile.suppliers !== null && { label: "Total Suppliers", value: formatNumber(d.profile.suppliers, 0) },
    d.profile.staff !== null && { label: "Total Staff", value: formatNumber(d.profile.staff, 0) },
  ].filter(Boolean) as { label: string; value: string }[];

  // OD-33: always against the same days last month; targets are in the SR & DSR section only. The bar stops at 100 %, the figure does not.
  const benchmark = dec(progress?.previousMonthToDate ?? 0);
  const pct = progress && benchmark.gt(0) ? dec(progress.monthToDate).div(benchmark).times(100) : dec(0);
  const bar = Math.min(100, Math.round(pct.toNumber()));

  return (
    <>
      <PageHeader title="Dashboard" description={`Business overview for ${isoToDMY(d.today)} · all figures from posted records`} />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {profileRows.length > 0 && <SummaryCard title="Profile" icon={<Users className="h-4 w-4" />} rows={profileRows} />}
        {salesToday && (
          <SummaryCard title="Sales Today" icon={<ShoppingBag className="h-4 w-4" />} accent="emerald" rows={[
            { label: "Total Sales", value: money(salesToday.total), sub: `${salesToday.invoices} invoice(s)`, strong: true },
            { label: "Cash Sales", value: money(salesToday.cash) },
            { label: "Credit Sales", value: money(salesToday.credit) },
            { label: "Due Sales", value: money(salesToday.due), sub: `Outstanding ${money(salesToday.dueOutstanding)}` },
          ]} />
        )}
        {cashToday && (
          <SummaryCard title="Cash Transactions Today" icon={<Banknote className="h-4 w-4" />} accent="sky" rows={[
            { label: "Cash Received", value: money(cashToday.received) },
            { label: "Cash Payment", value: money(cashToday.paid) },
            { label: "Cash Balance", value: money(cashToday.balance), sub: "All cash, bank & mobile accounts", strong: true },
          ]} />
        )}
        {overall && (
          <SummaryCard title="Overall Balance" icon={<Scale className="h-4 w-4" />} accent="amber" rows={[
            { label: "Supplier Dues", value: money(overall.supplierDues), sub: dec(overall.supplierAdvances).gt(0) ? `Advances paid ${money(overall.supplierAdvances)}` : undefined },
            { label: "Retailer Dues", value: money(overall.customerDues), sub: dec(overall.customerAdvances).gt(0) ? `Customer advances ${money(overall.customerAdvances)}` : undefined },
            { label: "SR & DSR Balance", value: money(overall.srBalance), sub: dec(overall.commissionPayable).gt(0) ? `Commission payable ${money(overall.commissionPayable)}` : "Field cash not yet deposited" },
          ]} />
        )}
      </div>

      {expensesToday && pl && pendingApprovals && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <SummaryCard title="Expenses Today" icon={<Receipt className="h-4 w-4" />} accent="brand" rows={[
            { label: "Posted expenses", value: money(expensesToday.total), sub: `${expensesToday.count} expense(s) · reversed ones excluded`, strong: true },
          ]} />
          <section aria-label="Profit & Loss — this month" className="overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm">
            <header className="flex items-center gap-2 bg-emerald-600 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-white">
              <TrendingUp className="h-4 w-4" />Profit &amp; Loss — this month
            </header>
            <dl className="divide-y divide-zinc-100 text-sm">
              {[
                { label: "Net sales", value: pl.sales },
                { label: "Gross profit", value: pl.grossProfit },
                { label: "Other income", value: pl.otherIncome },
                { label: "Operating expenses", value: pl.expenses },
              ].map((r) => (
                <div key={r.label} className="flex justify-between px-4 py-2"><dt className="text-zinc-600">{r.label}</dt><dd className="num font-semibold">{money(r.value)}</dd></div>
              ))}
              <div className="flex justify-between px-4 py-2">
                <dt className="font-medium text-zinc-900">{dec(pl.netProfit).lt(0) ? "Net loss" : "Net profit"}</dt>
                <dd className={`num font-bold ${dec(pl.netProfit).lt(0) ? "text-red-600" : "text-emerald-700"}`}>{money(pl.netProfit)}</dd>
              </div>
            </dl>
            <p className="border-t border-zinc-100 px-4 py-2 text-[11px] text-zinc-500">
              {formatDate(pl.from)} to {formatDate(pl.to)} from the ledger · <Link className="text-brand-700 underline" href={`/accounting/statements/profit-loss?from=${pl.from}&to=${pl.to}`}>full statement</Link>
            </p>
          </section>
          <section aria-label="Pending accounting approvals" className="overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm">
            <header className="flex items-center gap-2 bg-amber-600 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-white">
              <ClipboardCheck className="h-4 w-4" />Pending Accounting Approvals
            </header>
            {pendingApprovals.total === 0 ? <Empty>Nothing is waiting for approval.</Empty> : (
              <dl className="divide-y divide-zinc-100 text-sm">
                <div className="flex justify-between px-4 py-2"><dt className="text-zinc-600">Waiting for your decision</dt><dd className="num font-bold">{pendingApprovals.forYou}</dd></div>
                <div className="flex justify-between px-4 py-2"><dt className="text-zinc-600">Your own requests (another user decides)</dt><dd className="num font-semibold">{pendingApprovals.yours}</dd></div>
                {pendingApprovals.byType.map((t) => (
                  <div key={t.type} className="flex justify-between px-4 py-2"><dt className="text-zinc-600">{t.label}</dt><dd className="num font-semibold">{t.count}</dd></div>
                ))}
              </dl>
            )}
            <p className="border-t border-zinc-100 px-4 py-2 text-[11px] text-zinc-500">
              {pendingApprovals.total} pending{pendingApprovals.oldest ? ` · oldest ${formatDateTime(pendingApprovals.oldest)}` : ""} · <Link className="text-brand-700 underline" href="/accounting/approvals">open approvals</Link>
            </p>
          </section>
        </div>
      )}

      {srMonth && (
        <SrFigures title="SR & DSR — this month" icon={<UserCheck className="h-4 w-4" />} money={money} fieldCash={srMonth.fieldCash}
          commissionPayable={srMonth.commissionPayable} pending={srMonth.pendingCollections} targets={srMonth.targets} />
      )}

      {dailySales && monthlySales && (
        <div className="mt-4 grid gap-4 xl:grid-cols-2">
          <Card>
            <CardHeader title="Daily Sales — last 30 days" />
            <CardBody>
              <SalesChart
                xLabel="Date" numberStyle={style} emptyText="No posted sales in the last 30 days"
                data={dailySales.map((r) => ({ label: `${r.day.slice(8, 10)}/${r.day.slice(5, 7)}`, tooltipLabel: isoToDMY(r.day), value: r.total }))}
              />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Monthly Sales — last 12 months" />
            <CardBody>
              <SalesChart
                xLabel="Month" numberStyle={style} emptyText="No posted sales in the last 12 months"
                data={monthlySales.map((r) => ({ label: MONTHS[Number(r.month.slice(5, 7)) - 1], tooltipLabel: `${MONTHS[Number(r.month.slice(5, 7)) - 1]} ${r.month.slice(0, 4)}`, value: r.total }))}
              />
            </CardBody>
          </Card>
        </div>
      )}

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        {progress && (
          <Card>
            <CardHeader title="Sales Progress — this month" />
            <CardBody className="space-y-4">
              <div>
                <p className="text-xs text-zinc-500">Month to date</p>
                <p className="num text-2xl font-semibold text-zinc-900">{money(progress.monthToDate)}</p>
              </div>
              <div>
                <div className="mb-1 flex justify-between text-xs text-zinc-600">
                  <span>Against the same days last month</span>
                  <span className="num">{benchmark.gt(0) ? `${pct.toFixed(0)}%` : "—"}</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-zinc-100" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-label="Sales against the same days last month" aria-valuenow={bar}>
                  <div className="h-full rounded-full bg-brand-700" style={{ width: `${bar}%` }} />
                </div>
                <p className="num mt-1 text-xs text-zinc-500">Last month to date {money(progress.previousMonthToDate)}</p>
              </div>
              <div className="flex justify-between border-t border-zinc-100 pt-3 text-sm">
                <span className="text-zinc-600">Collections this month</span>
                <span className="num font-semibold">{money(progress.collectionsMonthToDate)}</span>
              </div>
            </CardBody>
          </Card>
        )}
        {accountBalances && (
          <Card>
            <CardHeader title="Account Balance" />
            <CardBody className="p-0">
              {accountBalances.length === 0 ? <Empty>No money accounts</Empty> : (
                <ul className="divide-y divide-zinc-100">
                  {accountBalances.map((a) => (
                    <li key={a.id} className="flex items-center justify-between px-4 py-2.5 text-sm">
                      <span className="flex items-center gap-2">{a.name}<Badge tone="gray">{a.kind.replace("_", " ").toLowerCase()}</Badge></span>
                      <span className={`num font-semibold ${dec(a.balance).lt(0) ? "text-red-600" : "text-zinc-900"}`}>{money(a.balance)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>
        )}
        {lowStock && (
          <Card>
            <CardHeader title="Low Stock Alerts" icon={<AlertTriangle className="h-4 w-4 text-amber-600" />} action={lowStock.total > 0 ? <Badge tone="amber">{lowStock.total} item(s)</Badge> : undefined} />
            <CardBody className="p-0">
              {lowStock.rows.length === 0 ? <Empty>No products are at or below their minimum stock.</Empty> : (
                <ul className="divide-y divide-zinc-100">
                  {lowStock.rows.map((p) => (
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
        {recentTransactions && (
          <Card>
            <CardHeader title="Recent Transactions" />
            <CardBody className="p-0">
              {recentTransactions.length === 0 ? <Empty>No transactions have been posted yet.</Empty> : (
                <ul className="divide-y divide-zinc-100">
                  {recentTransactions.map((t) => (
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
        {recentSales && (
          <Card>
            <CardHeader title="Recent Sales" />
            <CardBody className="p-0">
              {recentSales.length === 0 ? <Empty>No sales have been posted yet.</Empty> : (
                <ul className="divide-y divide-zinc-100">
                  {recentSales.map((s) => (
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
        {topProducts && (
          <Card>
            <CardHeader title="Top Selling Products — this month" />
            <CardBody className="p-0">
              {topProducts.length === 0 ? <Empty>No product sales this month.</Empty> : (
                <ol className="divide-y divide-zinc-100">
                  {topProducts.map((p, i) => (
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
        {topRetailers && (
          <Card>
            <CardHeader title="Top Retailers — this month" />
            <CardBody className="p-0">
              {topRetailers.length === 0 ? <Empty>No customer sales this month.</Empty> : (
                <ol className="divide-y divide-zinc-100">
                  {topRetailers.map((c, i) => (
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
      {!seeSales && !seeAccounts && !seeStock && !srMonth && profileRows.length === 0 && (
        <Card className="mt-4"><CardBody><p className="text-sm text-zinc-600">Your role has no dashboard widgets. Use the menu to open your modules, or see <Link className="text-brand-700 underline" href="/profile">your profile</Link>.</p></CardBody></Card>
      )}
    </>
  );
}
