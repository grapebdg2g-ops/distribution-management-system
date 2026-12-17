import Link from "next/link";
import { Download } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { areaOptions, dueList } from "@/server/modules/customers/service";
import { repOptions } from "@/server/modules/sr/service";
import { scopeOf } from "@/server/modules/sr/scope";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { SearchBox, FilterSelect } from "@/components/ui/filters";
import { AsOfDate } from "../../stock/as-of";
import { formatBDT } from "@/lib/money";
import { formatDate, isValidISODate } from "@/lib/dates";
import { PrintButton } from "../../purchases/purchase-actions";

export const metadata = { title: "Customer due list" };

export default async function DuesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("customers", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const sp = await searchParams;
  const asOf = sp.asOf && isValidISODate(sp.asOf) ? sp.asOf : undefined;
  const scope = scopeOf(auth); // P5-Q5: a self-service rep sees only its own customers' dues
  const [d, areas, reps] = await Promise.all([dueList({ asOf, search: sp.search, area: sp.area, salesRepId: sp.salesRepId, scope }), areaOptions(), repOptions([], scope)]);
  const qs = new URLSearchParams(Object.entries({ asOf, search: sp.search, area: sp.area, salesRepId: sp.salesRepId }).filter(([, v]) => v) as [string, string][]).toString();
  const n = (v: string) => (Number(v) ? formatBDT(v, { symbol: false }) : "");
  return (
    <>
      <PageHeader title="Customer due list & ageing" description={`As of ${formatDate(d.asOf)}. Ageing by invoice date; "Opening / other" is the part of a balance not on an open invoice (e.g. opening balances); a credit balance shows as an advance.`}
        actions={<div className="flex gap-2 print:hidden">
          {!scope && can(auth, "customers", "EXPORT") && <a href={`/api/v1/customers/dues/export?${qs}`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"><Download className="h-4 w-4" />CSV</a>}
          {can(auth, "customers", "PRINT") && <PrintButton />}
        </div>} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3 print:hidden">
          <SearchBox placeholder="Search name, code, mobile" />
          <FilterSelect name="area" label="Area" options={areas.map((a) => ({ value: a, label: a }))} />
          <FilterSelect name="salesRepId" label="SR/DSR" options={reps.map((r) => ({ value: r.id, label: `${r.name} (${r.type})` }))} />
          <AsOfDate ariaLabel="Dues as of date" />
        </div>
        <Table>
          <THead><tr><Th>Customer</Th><Th>Area</Th><Th align="right">0–30</Th><Th align="right">31–60</Th><Th align="right">61–90</Th><Th align="right">90+</Th><Th align="right">Opening / other</Th><Th align="right">Advance</Th><Th align="right">Balance (৳)</Th></tr></THead>
          <TBody>
            {d.rows.length === 0 && <EmptyRow colSpan={9}>No customer has a balance.</EmptyRow>}
            {d.rows.map((r) => (
              <tr key={r.customerId}>
                <Td><Link href={`/customers/${r.customerId}`} className="font-medium hover:text-brand-700 hover:underline">{r.name}</Link> <span className="font-mono text-xs text-zinc-500">{r.code}</span><div className="text-xs text-zinc-500">{r.mobile}</div></Td>
                <Td className="text-xs">{r.area ?? ""}</Td>
                <Td align="right">{n(r.d0_30)}</Td><Td align="right">{n(r.d31_60)}</Td><Td align="right" className="text-amber-700">{n(r.d61_90)}</Td><Td align="right" className="text-red-700">{n(r.d90p)}</Td>
                <Td align="right">{n(r.other)}</Td><Td align="right" className="text-emerald-700">{n(r.advance)}</Td>
                <Td align="right" className="font-semibold">{formatBDT(r.balance, { symbol: false })}</Td>
              </tr>
            ))}
            {d.rows.length > 0 && <tr className="bg-zinc-50 font-semibold"><Td colSpan={2}>Total</Td>
              <Td align="right">{n(d.totals.d0_30)}</Td><Td align="right">{n(d.totals.d31_60)}</Td><Td align="right">{n(d.totals.d61_90)}</Td><Td align="right">{n(d.totals.d90p)}</Td>
              <Td align="right">{n(d.totals.other)}</Td><Td align="right">{n(d.totals.advance)}</Td><Td align="right">{formatBDT(d.totals.balance, { symbol: false })}</Td></tr>}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
