import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listStructures, structureEmployees } from "@/server/modules/salary/structures";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { FilterSelect } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { formatBDT } from "@/lib/money";
import { formatDateTime } from "@/lib/dates";
import { StructureDialog } from "../salary-actions";
import { SalaryTabs } from "../tabs";

export const metadata = { title: "Salary structures" };

/** Salary structures by employee (salary:VIEW; add or correct with salary:CREATE). History is kept; nothing is deleted. */
export default async function StructuresPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("salary");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const employeeId = params.employeeId && params.employeeId.length <= 40 ? params.employeeId : undefined;
  const [rows, employees] = await Promise.all([listStructures({ employeeId }), structureEmployees()]);
  const mayCreate = can(auth, "salary", "CREATE");
  const selected = employeeId ? employees.find((e) => e.id === employeeId) : undefined;
  return (
    <>
      <PageHeader title="Salary structures" description="Each employee's gross salary and recurring allowances and deductions, from a month onwards. A new structure from a later month replaces the earlier one; a structure a submitted or posted sheet used is locked."
        actions={mayCreate && (selected?.needsExitDate
          ? <Link href={`/staff/${selected.id}`} className="inline-flex h-10 items-center rounded-lg border border-amber-300 bg-amber-50 px-4 text-sm font-medium text-amber-900 hover:bg-amber-100">Enter the exit date on the profile first</Link>
          : <StructureDialog employees={employees} employeeId={selected?.id} />)} />
      <SalaryTabs active="structures" />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <FilterSelect name="employeeId" label="Employee" options={employees.map((e) => ({ value: e.id, label: `${e.name} (${e.code})` }))} />
        </div>
        <Table>
          <THead><tr><Th>Employee</Th><Th>From</Th><Th align="right">Gross</Th><Th>Recurring components</Th><Th>Recorded</Th><Th>State</Th>{mayCreate && <Th />}</tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={7}>No salary structures{selected ? ` for ${selected.name}` : ""}.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="text-sm"><Link href={`/salary/structures?employeeId=${r.employee.id}`} className="text-brand-700 hover:underline">{r.employee.name}</Link> <span className="text-xs text-zinc-500">({r.employee.code})</span></Td>
                <Td className="text-xs">{r.month}</Td>
                <Td align="right" className="font-medium">{formatBDT(r.gross)}</Td>
                <Td className="max-w-sm text-xs text-zinc-600">{r.components.length === 0 ? "—" : r.components.map((c) => <div key={c.id}>{c.type === "DEDUCTION" ? "−" : "+"} {c.name} {formatBDT(c.amount)}</div>)}{r.note && <div className="text-zinc-500">{r.note}</div>}</Td>
                <Td className="text-xs">{r.createdBy}<br />{formatDateTime(r.createdAt)}{r.updatedBy && <><br />corrected by {r.updatedBy}</>}</Td>
                <Td>{r.locked ? <Badge tone="gray">locked</Badge> : <Badge tone="green">open</Badge>}</Td>
                {mayCreate && <Td align="right">{!r.locked && <StructureDialog employees={employees} structure={{ id: r.id, employeeId: r.employee.id, effectiveFrom: r.effectiveFrom, gross: r.gross, note: r.note, components: r.components }} />}</Td>}
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
