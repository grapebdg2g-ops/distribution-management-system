import Link from "next/link";
import { Download } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listCustomers } from "@/server/modules/customers/service";
import { areaChoices } from "@/server/modules/sr/areas";
import { repOptions } from "@/server/modules/sr/service";
import { scopeOf } from "@/server/modules/sr/scope";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, SortTh, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { SearchBox, FilterSelect } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { formatBDT } from "@/lib/money";
import { CustomerDialog } from "./customer-dialog";
import { toFormValues } from "./form-values";

export const metadata = { title: "Customers" };

const TYPE_LABEL: Record<string, string> = { WHOLESALE: "Wholesale", RETAIL: "Retail", BOTH: "Both" };

export default async function CustomersPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("customers", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const scope = scopeOf(auth);
  const [{ rows, total }, areas, reps] = await Promise.all([
    listCustomers({ ...q, status: params.status, type: params.type, area: params.area, areaId: params.areaId, repId: params.repId }, scope),
    areaChoices(), scope ? Promise.resolve([]) : repOptions(),
  ]);
  const canEdit = can(auth, "customers", "EDIT");
  const canDeactivate = can(auth, "customers", "DELETE");
  const exportQs = new URLSearchParams(Object.entries({ search: params.search, status: params.status, type: params.type, area: params.area, areaId: params.areaId, repId: params.repId }).filter(([, v]) => v) as [string, string][]).toString();
  return (
    <>
      <PageHeader title={scope ? "My customers" : "Customers"} description={scope ? "Customers assigned to you. Balance = receivable from the customer ledger." : "Balance = receivable from the customer ledger (negative = advance / credit)."}
        actions={<>
          <Link href="/customers/dues" className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">Due list &amp; ageing</Link>
          {!scope && can(auth, "customers", "EXPORT") && <a href={`/api/v1/customers/export?${exportQs}`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"><Download className="h-4 w-4" />CSV</a>}
          {can(auth, "customers", "CREATE") && <CustomerDialog />}
        </>} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Search name, code, shop, mobile, area" />
          <FilterSelect name="type" label="Type" options={[{ value: "WHOLESALE", label: "Wholesale" }, { value: "RETAIL", label: "Retail" }, { value: "BOTH", label: "Both" }]} />
          <FilterSelect name="areaId" label="Area" options={areas.map((a) => ({ value: a.id, label: a.name }))} />
          {!scope && <FilterSelect name="repId" label="SR / DSR" options={[{ value: "none", label: "No SR / DSR" }, ...reps.map((r) => ({ value: r.id, label: `${r.name} (${r.code})` }))]} />}
          <FilterSelect name="status" label="Status" options={[{ value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }]} />
        </div>
        <Table>
          <THead><tr>
            <SortTh label="Code" field="code" params={params} basePath="/customers" />
            <SortTh label="Name" field="name" params={params} basePath="/customers" />
            <Th>Mobile</Th><SortTh label="Area" field="area" params={params} basePath="/customers" /><Th>SR / DSR</Th><Th>Type</Th>
            <Th align="right">Credit limit (৳)</Th><Th align="right">Balance (৳)</Th><Th>Status</Th>{(canEdit || canDeactivate) && <Th align="right">Actions</Th>}
          </tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={10}>No customers match these filters.</EmptyRow>}
            {rows.map((c) => (
              <tr key={c.id}>
                <Td className="font-mono text-xs">{c.code}</Td>
                <Td className="font-medium">
                  <Link href={`/customers/${c.id}`} className="text-zinc-900 hover:text-brand-700 hover:underline">{c.name}</Link>
                  {c.isWalkIn && <Badge tone="brand" className="ml-2">walk-in · cash only</Badge>}
                  {c.businessName && <div className="text-xs text-zinc-500">{c.businessName}</div>}
                </Td>
                <Td className="text-xs">{c.isWalkIn ? "—" : c.mobile}</Td>
                <Td className="text-xs">{c.areaName ?? c.area ?? ""}</Td>
                <Td className="text-xs">{c.rep ? `${c.rep.name} (${c.rep.code})` : c.isWalkIn ? "—" : <span className="text-zinc-400">none</span>}</Td>
                <Td className="text-xs">{TYPE_LABEL[c.type]}</Td>
                <Td align="right">{formatBDT(c.creditLimit.toString(), { symbol: false })}</Td>
                <Td align="right" className={Number(c.balance) > 0 ? "font-medium text-zinc-900" : Number(c.balance) < 0 ? "text-emerald-700" : "text-zinc-500"}>{formatBDT(c.balance, { symbol: false })}</Td>
                <Td><Badge tone={c.status === "ACTIVE" ? "green" : "gray"}>{c.status.toLowerCase()}</Badge></Td>
                {(canEdit || canDeactivate) && <Td align="right"><div className="flex justify-end gap-1">
                  {canEdit && !scope && <CustomerDialog customer={toFormValues(c)} isWalkIn={c.isWalkIn} />}
                  {!c.isWalkIn && c.status === "ACTIVE" && canDeactivate && !scope && <ConfirmAction size="sm" variant="ghost" label="Deactivate" title={`Deactivate ${c.name}?`} message="An inactive customer cannot be chosen on new orders, invoices or collections. Its history and balance stay." path={`/api/v1/customers/${c.id}`} method="DELETE" danger />}
                  {c.status === "INACTIVE" && canEdit && !scope && <ConfirmAction size="sm" variant="ghost" label="Activate" title={`Activate ${c.name}?`} message="The customer can be chosen on new documents again." path={`/api/v1/customers/${c.id}/activate`} />}
                </div></Td>}
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/customers" />
      </Card>
    </>
  );
}
