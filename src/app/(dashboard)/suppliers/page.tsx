import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listSuppliers } from "@/server/modules/suppliers/service";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, SortTh, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { SearchBox, FilterSelect } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { formatBDT } from "@/lib/money";
import { DeleteRecord } from "../products/catalog-dialogs";
import { SupplierDialog } from "./supplier-dialog";

export const metadata = { title: "Suppliers" };

export default async function SuppliersPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("suppliers");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const { rows, total } = await listSuppliers({ ...q, status: params.status });
  const canEdit = can(auth, "suppliers", "EDIT");
  const canDelete = can(auth, "suppliers", "DELETE");
  return (
    <>
      <PageHeader title="Suppliers" description="Balance = amount payable from the supplier ledger (negative = advance paid)."
        actions={can(auth, "suppliers", "CREATE") && <SupplierDialog />} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Search name, code, contact, mobile" />
          <FilterSelect name="status" label="Status" options={[{ value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }]} />
        </div>
        <Table>
          <THead><tr>
            <SortTh label="Code" field="code" params={params} basePath="/suppliers" />
            <SortTh label="Company" field="companyName" params={params} basePath="/suppliers" />
            <Th>Contact</Th><Th align="right">Balance (৳)</Th><Th>Status</Th>{(canEdit || canDelete) && <Th align="right">Actions</Th>}
          </tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={6}>No suppliers match these filters.</EmptyRow>}
            {rows.map((s) => (
              <tr key={s.id}>
                <Td className="font-mono text-xs">{s.code}</Td>
                <Td className="font-medium"><Link href={`/suppliers/${s.id}`} className="text-zinc-900 hover:text-brand-700 hover:underline">{s.companyName}</Link></Td>
                <Td className="text-xs">{s.contactPerson ?? ""}{s.contactPerson && <br />}{s.mobile}</Td>
                <Td align="right" className={Number(s.balance) > 0 ? "font-medium text-zinc-900" : Number(s.balance) < 0 ? "text-emerald-700" : "text-zinc-500"}>{formatBDT(s.balance, { symbol: false })}</Td>
                <Td><Badge tone={s.status === "ACTIVE" ? "green" : "gray"}>{s.status.toLowerCase()}</Badge></Td>
                {(canEdit || canDelete) && <Td align="right"><div className="flex justify-end">
                  {canEdit && <SupplierDialog supplier={{ id: s.id, code: s.code, companyName: s.companyName, contactPerson: s.contactPerson ?? "", mobile: s.mobile, email: s.email ?? "", address: s.address ?? "", status: s.status }} />}
                  {canDelete && <DeleteRecord path={`/api/v1/suppliers/${s.id}`} name={s.companyName} what="supplier" />}
                </div></Td>}
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/suppliers" />
      </Card>
    </>
  );
}
