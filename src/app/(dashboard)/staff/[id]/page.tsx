import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { employeeHistory, getEmployee } from "@/server/modules/staff/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { formatDate, formatDateTime } from "@/lib/dates";
import { EmployeeForm, type ProfileValues } from "../employee-form";
import { DeactivateEmployee, ReactivateEmployee } from "./status-dialogs";
import { LinkLoginDialog } from "./link-login";
import { listStructures, structureEmployees } from "@/server/modules/salary/structures";
import { employeeSalaryLines } from "@/server/modules/salary/sheets";
import { listPayments } from "@/server/modules/salary/payments";
import { formatBDT } from "@/lib/money";
import { StructureDialog } from "../../salary/salary-actions";
import { PaymentStatusBadge, SheetStatusBadge } from "../../salary/tabs";

export const metadata = { title: "Employee" };

const ACTIONS: Record<string, string> = {
  CREATE: "Created", UPDATE: "Updated", ACTIVATE: "Reactivated", DEACTIVATE: "Deactivated", LINK_USER: "Login linked", UNLINK_USER: "Login unlinked",
};
/** History shows which fields changed (never values of legacy fields: none are recorded). */
function changed(before: unknown, after: unknown): string {
  const b = (before && typeof before === "object" ? before : {}) as Record<string, unknown>;
  const a = (after && typeof after === "object" ? after : {}) as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(a)])].filter((k) => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null) && k !== "reason");
  const r = typeof a.reason === "string" && a.reason ? ` — reason: ${a.reason}` : "";
  return (before ? keys.join(", ") : "") + r;
}

/** Employee profile (staff:VIEW; edit with staff:EDIT). No NID, and no legacy salary fields (S13, B2); the salary section (Step 6c) is rendered only for salary:VIEW holders. */
export default async function EmployeePage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("staff");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const e = await getEmployee(id).catch((err) => { if (err instanceof AppError && err.code === "NOT_FOUND") notFound(); throw err; });
  const history = await employeeHistory(id);
  const canEdit = can(auth, "staff", "EDIT");
  // Phase 5 Step 6c: the salary section is rendered on the server only for salary:VIEW holders.
  const salaryView = can(auth, "salary", "VIEW");
  const salary = salaryView ? await Promise.all([listStructures({ employeeId: id }), employeeSalaryLines(id), can(auth, "salary", "CREATE") ? structureEmployees() : Promise.resolve(null), listPayments({ employeeId: id, page: 1, pageSize: 24, dir: "desc" })]) : null;
  const values: ProfileValues = {
    name: e.name, designation: e.designation ?? "", department: e.department ?? "", mobile: e.mobile ?? "", email: e.email ?? "",
    address: e.address ?? "", joinDate: e.joinDate ?? "", exitDate: e.exitDate ?? "", status: e.status,
  };
  return (
    <>
      <PageHeader
        title={e.name}
        description={<>{e.code}{e.designation ? ` · ${e.designation}` : ""}{e.department ? ` · ${e.department}` : ""} <Badge tone={e.status === "ACTIVE" ? "green" : "gray"}>{e.status.toLowerCase()}</Badge></>}
        actions={<>
          <Link href="/staff" className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">All staff</Link>
          {canEdit && !e.rep && e.status === "ACTIVE" && <DeactivateEmployee id={e.id} name={e.name} version={e.version} values={values} />}
          {canEdit && !e.rep && e.status === "INACTIVE" && <ReactivateEmployee id={e.id} name={e.name} version={e.version} values={values} />}
          {canEdit && !e.rep && <LinkLoginDialog employeeId={e.id} name={e.name} current={e.user ? { id: e.user.id, username: e.user.username } : null} />}
          {e.rep && <Link href={`/sr/${e.rep.id}`} className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">SR/DSR page ({e.rep.code})</Link>}
        </>}
      />
      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Joined / exit</p><p className="mt-1 text-sm text-zinc-700">{e.joinDate ? formatDate(e.joinDate) : "—"} / {e.exitDate ? formatDate(e.exitDate) : "—"}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Linked login</p><p className="mt-1 text-sm text-zinc-700">{e.user ? `${e.user.fullName} (${e.user.username})` : "—"}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">SR / DSR</p><p className="mt-1 text-sm text-zinc-700">{e.rep ? `${e.rep.code} · ${e.rep.type} · ${e.rep.status.toLowerCase()}` : "Not an SR / DSR"}</p></CardBody></Card>
      </div>
      <Card className="mb-4">
        <CardHeader title="Profile" />
        <CardBody>
          {canEdit
            ? <EmployeeForm key={e.version} employee={{ ...values, id: e.id, version: e.version, rep: e.rep ? { id: e.rep.id, code: e.rep.code } : null }} />
            : <dl className="grid gap-3 text-sm sm:grid-cols-2">
                {([["Mobile", e.mobile], ["Email", e.email], ["Address", e.address]] as const).map(([k, val]) => <div key={k}><dt className="text-xs uppercase text-zinc-500">{k}</dt><dd className="text-zinc-700">{val ?? "—"}</dd></div>)}
              </dl>}
        </CardBody>
      </Card>
      {salary && (
        <Card className="mb-4">
          <CardHeader title="Salary" action={salary[2] && (salary[2].find((x) => x.id === e.id)?.needsExitDate
            ? <span className="text-xs text-amber-800">Enter the exit date on the profile first</span>
            : <StructureDialog employees={salary[2].filter((x) => x.id === e.id)} employeeId={e.id} />)} />
          <Table>
            <THead><tr><Th>Structure from</Th><Th align="right">Gross</Th><Th>Recurring components</Th><Th>State</Th></tr></THead>
            <TBody>
              {salary[0].length === 0 && <EmptyRow colSpan={4}>No salary structure.</EmptyRow>}
              {salary[0].map((r) => (
                <tr key={r.id}>
                  <Td className="text-xs">{r.month}</Td>
                  <Td align="right">{formatBDT(r.gross)}</Td>
                  <Td className="text-xs text-zinc-600">{r.components.length === 0 ? "—" : r.components.map((c) => <div key={c.id}>{c.type === "DEDUCTION" ? "−" : "+"} {c.name} {formatBDT(c.amount)}</div>)}</Td>
                  <Td>{r.locked ? <Badge tone="gray">locked</Badge> : <Badge tone="green">open</Badge>}</Td>
                </tr>
              ))}
            </TBody>
          </Table>
          <Table>
            <THead><tr><Th>Sheet</Th><Th>Month</Th><Th align="right">Gross</Th><Th align="right">Allowances</Th><Th align="right">Deductions</Th><Th align="right">Net</Th><Th align="right">Paid</Th><Th align="right">Unpaid</Th><Th>Status</Th></tr></THead>
            <TBody>
              {salary[1].length === 0 && <EmptyRow colSpan={9}>Not on any salary sheet.</EmptyRow>}
              {salary[1].map((l) => (
                <tr key={l.id}>
                  <Td><Link href={`/salary/${l.sheetId}`} className="font-mono text-xs text-brand-700 hover:underline">{l.sheetNo}</Link></Td>
                  <Td className="text-xs">{l.monthLabel}</Td>
                  <Td align="right">{formatBDT(l.gross)}</Td>
                  <Td align="right">{formatBDT(l.allowances)}</Td>
                  <Td align="right">{formatBDT(l.deductions)}</Td>
                  <Td align="right" className="font-medium">{formatBDT(l.net)}</Td>
                  <Td align="right">{l.status === "DRAFT" || l.status === "SUBMITTED" ? "—" : formatBDT(l.paid)}</Td>
                  <Td align="right">{l.status === "POSTED" ? formatBDT(l.unpaid) : "—"}</Td>
                  <Td><SheetStatusBadge status={l.status} />{l.status === "POSTED" && Number(l.net) > 0 && <Link href={`/salary/payslips/${l.id}`} className="ml-2 text-xs text-brand-700 hover:underline">Payslip</Link>}</Td>
                </tr>
              ))}
            </TBody>
          </Table>
          <Table>
            <THead><tr><Th>Payment</Th><Th>Date</Th><Th>Month</Th><Th>Account</Th><Th align="right">Amount</Th><Th>Status</Th></tr></THead>
            <TBody>
              {salary[3].rows.length === 0 && <EmptyRow colSpan={6}>No salary payments.</EmptyRow>}
              {salary[3].rows.map((p) => (
                <tr key={p.id}>
                  <Td><Link href={`/salary/payments/${p.id}`} className="font-mono text-xs text-brand-700 hover:underline">{p.paymentNo}</Link></Td>
                  <Td className="text-xs">{formatDate(p.date)}</Td>
                  <Td className="text-xs">{p.sheet.monthLabel}</Td>
                  <Td className="text-xs">{p.moneyAccount.name}</Td>
                  <Td align="right">{formatBDT(p.amount)}</Td>
                  <Td><PaymentStatusBadge status={p.status} /></Td>
                </tr>
              ))}
            </TBody>
          </Table>
        </Card>
      )}
      <Card>
        <CardHeader title="History" />
        <Table>
          <THead><tr><Th>When</Th><Th>What</Th><Th>By</Th><Th>Details</Th></tr></THead>
          <TBody>
            {history.length === 0 && <EmptyRow colSpan={4}>No history recorded.</EmptyRow>}
            {history.map((h) => (
              <tr key={h.id}>
                <Td className="text-xs">{formatDateTime(h.createdAt)}</Td>
                <Td>{h.entity === "SalesRepresentative" ? `SR/DSR: ${h.action.toLowerCase()}` : (ACTIONS[h.action] ?? h.action)}</Td>
                <Td className="text-xs">{h.user?.fullName ?? "System"}</Td>
                <Td className="text-xs">{changed(h.before, h.after)}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
