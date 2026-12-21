import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listSheets } from "@/server/modules/salary/sheets";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { FilterSelect } from "@/components/ui/filters";
import { formatBDT } from "@/lib/money";
import { formatDateTime } from "@/lib/dates";
import { GenerateSheetDialog } from "./salary-actions";
import { SalaryTabs, SheetStatusBadge } from "./tabs";

export const metadata = { title: "Salary sheets" };

/** Phase 5 Step 6c: monthly salary sheets (salary:VIEW; generate with salary:CREATE). */
export default async function SalaryPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("salary");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const { rows, total } = await listSheets({ ...q, status: params.status, month: params.month });
  return (
    <>
      <PageHeader title="Salary" description="One salary sheet per month, generated from the salary structures in force. Another user approves it after the month ends, which posts it: Dr Salaries Expense, Cr Salaries Payable for each employee."
        actions={can(auth, "salary", "CREATE") && <GenerateSheetDialog />} />
      <SalaryTabs active="sheets" />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <FilterSelect name="status" label="Status" options={[{ value: "DRAFT", label: "Draft" }, { value: "SUBMITTED", label: "Submitted" }, { value: "POSTED", label: "Posted" }, { value: "REVERSED", label: "Reversed" }]} />
        </div>
        <Table>
          <THead><tr><Th>Sheet</Th><Th>Month</Th><Th align="right">Employees</Th><Th align="right">Total net</Th><Th align="right">Paid</Th><Th align="right">Unpaid</Th><Th>Status</Th><Th>Created</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={8}>No salary sheets yet.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td><Link href={`/salary/${r.id}`} className="font-mono text-xs text-brand-700 hover:underline">{r.sheetNo}</Link></Td>
                <Td className="text-xs">{r.monthLabel}</Td>
                <Td align="right">{r.employees}</Td>
                <Td align="right" className="font-medium">{formatBDT(r.totalNet)}</Td>
                <Td align="right">{r.status === "POSTED" || r.status === "REVERSED" ? formatBDT(r.paid) : "—"}</Td>
                <Td align="right">{r.unpaid !== null ? formatBDT(r.unpaid) : "—"}</Td>
                <Td><SheetStatusBadge status={r.status} /></Td>
                <Td className="text-xs">{formatDateTime(r.createdAt)}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/salary" />
      </Card>
    </>
  );
}
