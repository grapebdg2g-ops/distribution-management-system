import Link from "next/link";
import { notFound } from "next/navigation";
import { Printer } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { AppError } from "@/server/errors";
import { DELIVERY_NAMES, reportQuery, STATUS_NAMES } from "@/server/modules/reports/filters";
import { filterOptions, isReportKey, REPORT_DEFS, reportAllowed, runReport, type ReportDef } from "@/server/modules/reports/service";
import { EXPORT_LIMITS } from "@/lib/export-limits";
import { displayValue, isNumeric, type ReportTable } from "@/server/reports/types";
import { EVENT_LABELS } from "@/lib/messaging";
import { monthOptions } from "@/lib/month-options";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { ExportLinks } from "@/components/ui/export-links";
import { Card } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { AsOfDate, DateRange, FilterSelect } from "@/components/ui/filters";

const PAGE_SIZE = 100;
const btn = "inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50";
const named = (x: Record<string, string>) => Object.entries(x).map(([value, label]) => ({ value, label }));
type Props = { params: Promise<{ report: string }>; searchParams: Promise<Record<string, string | undefined>> };

export async function generateMetadata({ params }: Props) {
  const { report } = await params;
  return { title: isReportKey(report) ? REPORT_DEFS[report].title : "Report" };
}

/** One report on screen, 100 rows a page; totals always cover every row (docs/PHASE5_STEP8_PLAN.md §5). */
export default async function ReportPage({ params, searchParams }: Props) {
  const { auth, allowed } = await pageAccess("reports");
  const { report } = await params;
  if (!allowed) return <AccessDenied />;
  if (!isReportKey(report)) notFound();
  if (!reportAllowed(auth, report)) return <AccessDenied />;
  const def: ReportDef = REPORT_DEFS[report];
  const sp = await searchParams;
  const opts = await filterOptions(def.filters);
  const months = monthOptions(60);
  let t: ReportTable | null = null;
  let problem = "";
  const parsed = reportQuery.safeParse(sp);
  if (!parsed.success) problem = parsed.error.issues[0].message;
  else try { t = await runReport(auth, report, parsed.data); } catch (e) { if (e instanceof AppError && e.code === "VALIDATION_ERROR") problem = e.message; else throw e; }
  const qs = new URLSearchParams(Object.entries(parsed.data ?? {}).filter(([, v]) => v) as [string, string][]).toString();
  const total = t?.rows.length ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(pageCount, Math.max(1, Number.parseInt(sp.page ?? "1", 10) || 1));
  const canExport = t && reportAllowed(auth, report, "EXPORT");
  return (
    <>
      <PageHeader title={def.title} description={<><Link href="/reports" className="text-brand-700 hover:underline">Reports</Link> · {def.about}</>}
        actions={<>
          {canExport && <ExportLinks href={`/api/v1/reports/${report}?${qs}`} rows={total} csvLabel="CSV" note={false} />}
          {t && total <= EXPORT_LIMITS.print && reportAllowed(auth, report, "PRINT") && <Link href={`/reports/${report}/print?${qs}`} className={btn}><Printer className="h-4 w-4" />Print</Link>}
        </>} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          {def.filters.includes("period") && <DateRange />}
          {def.filters.includes("months") && <><FilterSelect name="from" label="From month" none="From month" options={months} /><FilterSelect name="to" label="To month" none="To month" options={months} /></>}
          {def.filters.includes("asOf") && <AsOfDate />}
          {def.filters.includes("days") && <FilterSelect name="days" label="No sale in the last" none="No sale in 90 days" options={["30", "60", "120", "180", "365"].map((d) => ({ value: d, label: `No sale in ${d} days` }))} />}
          {def.filters.includes("compare") && <FilterSelect name="compare" label="Compare with" none="No comparison" options={[{ value: "previous", label: "Previous period" }, { value: "year", label: "Same period last year" }]} />}
          {def.filters.includes("channel") && <FilterSelect name="channel" label="Channel" options={[{ value: "WHOLESALE", label: "Wholesale" }, { value: "RETAIL", label: "Retail" }]} />}
          {def.filters.includes("rep") && <FilterSelect name="repId" label="SR / DSR" none={report === "sr-statement" ? "Choose an SR / DSR" : undefined} options={opts.reps} />}
          {def.filters.includes("area") && <FilterSelect name="areaId" label="Area" options={opts.areas} />}
          {def.filters.includes("category") && <FilterSelect name="categoryId" label="Category" options={opts.categories} />}
          {def.filters.includes("brand") && <FilterSelect name="brandId" label="Brand" options={opts.brands} />}
          {def.filters.includes("account") && <FilterSelect name="accountId" label="Account" options={opts.accounts} />}
          {def.filters.includes("supplier") && <FilterSelect name="supplierId" label="Supplier" options={opts.suppliers} />}
          {def.filters.includes("commissionStatus") && <FilterSelect name="status" label="Status" options={named(STATUS_NAMES)} />}
          {def.filters.includes("event") && <FilterSelect name="event" label="Event" options={named(EVENT_LABELS)} />}
          {def.filters.includes("medium") && <FilterSelect name="medium" label="Sent by" options={[{ value: "SMS", label: "SMS" }, { value: "EMAIL", label: "E-mail" }]} />}
          {def.filters.includes("messageStatus") && <FilterSelect name="delivery" label="Status" options={named(DELIVERY_NAMES)} />}
        </div>
        {problem && <Alert tone="info" className="m-3">{problem}</Alert>}
        {t && total > EXPORT_LIMITS.pdf && <Alert tone="info" className="m-3">PDF and print take at most {EXPORT_LIMITS.pdf.toLocaleString("en-US")} rows, Excel and CSV {EXPORT_LIMITS.csv.toLocaleString("en-US")}. Narrow the filters to get the missing buttons back.</Alert>}
        {t && (
          <>
            <p className="px-4 pt-3 text-sm text-zinc-600">{t.filters.map(([k, v]) => `${k}: ${v}`).join(" · ")}</p>
            {/* Many columns: narrower cells and wrapped heads, so that the last column is in view on a laptop. */}
            <Table className={t.columns.length > 8 ? "mt-2 [&_td]:px-2 [&_th]:whitespace-normal [&_th]:px-2 [&_th]:align-bottom [&_th]:tracking-normal" : "mt-2"}>
              <THead><tr>{t.columns.map((c) => <Th key={c.key} align={isNumeric(c.type) ? "right" : "left"}>{c.label}</Th>)}</tr></THead>
              <TBody>
                {total === 0 && <EmptyRow colSpan={t.columns.length}>No data for these filters.</EmptyRow>}
                {t.rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((r, i) => (
                  <tr key={i}>{t.columns.map((c) => <Td key={c.key} align={isNumeric(c.type) ? "right" : "left"} className={c.key === "code" ? "font-mono text-xs" : undefined}>{displayValue(r[c.key], c.type) || (c.type === "percent" ? "—" : "")}</Td>)}</tr>
                ))}
                {t.totals && total > 0 && <tr className="bg-zinc-50 font-semibold" data-testid="report-total">{t.columns.map((c) => <Td key={c.key} align={isNumeric(c.type) ? "right" : "left"} className="font-semibold text-zinc-900">{displayValue(t.totals![c.key], c.type)}</Td>)}</tr>}
              </TBody>
            </Table>
            <Pagination page={page} pageSize={PAGE_SIZE} total={total} pageCount={pageCount} params={sp} basePath={`/reports/${report}`} />
            <ul className="space-y-1 border-t border-zinc-100 p-4 text-xs text-zinc-500">{t.notes.map((n) => <li key={n}>{n}</li>)}</ul>
          </>
        )}
      </Card>
    </>
  );
}
