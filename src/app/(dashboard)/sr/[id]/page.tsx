import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { getRep, listReps } from "@/server/modules/sr/service";
import { repCustomers } from "@/server/modules/sr/assignments";
import { scopeOf } from "@/server/modules/sr/scope";
import { repBalance, repStatement, type RepAccountKey } from "@/server/modules/sr/ledger";
import { targetAchievementReport } from "@/server/modules/sr/targets";
import { monthLabel } from "@/lib/target-calc";
import { prisma } from "@/server/db";
import { DateRange, FilterSelect } from "@/components/ui/filters";
import { formatBDT } from "@/lib/money";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { formatDate, todayISO } from "@/lib/dates";
import { RepDialog } from "../rep-dialog";
import { LinkUserDialog } from "./link-user";

export const metadata = { title: "SR / DSR" };

const SOURCE_TEXT: Record<string, string> = {
  SR_COLLECTION: "Field collection", SR_DEPOSIT: "Deposit", SR_WRITE_OFF: "Shortage write-off", COMMISSION_OFFSET: "Commission offset", REVERSAL: "Reversal",
};

/**
 * SR/DSR profile (M1): area, supervisor, self-service login, cash held and commission owed (from journal lines),
 * the rep statement, assigned customers and (an SR) its DSRs.
 */
export default async function RepPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("sr", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const sp = await searchParams;
  const scope = scopeOf(auth);
  const account: RepAccountKey = sp.account === "COMMISSION_PAYABLE" ? "COMMISSION_PAYABLE" : "SR_RECEIVABLE";
  const iso = (x: string | undefined) => (x && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : undefined);
  const r = await getRep(id, scope).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const thisMonth = todayISO().slice(0, 7);
  const [y0, m0] = thisMonth.split("-").map(Number);
  const firstMonth = m0 === 12 ? `${y0}-01` : `${y0 - 1}-${String(m0 + 1).padStart(2, "0")}`; // the last 12 months
  const [customers, team, held, owed, statement, targets] = await Promise.all([
    repCustomers(id),
    r.type === "SR" && !scope ? listReps({ page: 1, pageSize: 200, dir: "asc", supervisorId: id }) : Promise.resolve({ rows: [], total: 0 }),
    repBalance(prisma, id, "SR_RECEIVABLE"),
    repBalance(prisma, id, "COMMISSION_PAYABLE"),
    repStatement(id, account, { from: iso(sp.from), to: iso(sp.to) }, scope),
    targetAchievementReport({ from: firstMonth, to: thisMonth, repId: id }, scope),
  ]);
  const pct = (p: string | null) => (p === null ? "—" : `${p} %`);
  const canEdit = can(auth, "sr", "EDIT") && !scope;
  return (
    <>
      <PageHeader title={`${r.name} (${r.code})`}
        description={<><Badge tone={r.type === "SR" ? "brand" : "blue"}>{r.type}</Badge> <Badge tone={r.status === "ACTIVE" ? "green" : "gray"}>{r.status.toLowerCase()}</Badge> · {r.mobile}</>}
        actions={<div className="flex gap-2">
          {!scope && <Link href="/sr" className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">All SR / DSRs</Link>}
          {canEdit && <LinkUserDialog repId={r.id} repName={r.name} current={r.user ? { id: r.user.id, username: r.user.username } : null} />}
          {canEdit && <RepDialog rep={{ id: r.id, code: r.code, name: r.name, type: r.type, mobile: r.mobile, status: r.status, areaId: r.areaId ?? "", supervisorId: r.supervisorId ?? "", exitDate: r.exitDate ?? "" }} />}
        </div>} />
      <div className="mb-4 grid gap-4 sm:grid-cols-4">
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Area</p><p className="mt-1 text-lg font-semibold text-zinc-900">{r.areaName ?? "—"}</p>{r.areaActive === false && <p className="text-xs text-amber-700">area inactive</p>}</CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Supervisor</p><p className="mt-1 text-lg font-semibold text-zinc-900">{r.type === "SR" ? "— (SR)" : r.supervisorName ?? "None"}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Assigned customers</p><p className="mt-1 text-2xl font-semibold text-zinc-900">{r.customers}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Self-service login</p><p className="mt-1 text-lg font-semibold text-zinc-900">{r.user ? r.user.username : "Not linked"}</p>{r.user && r.user.status !== "ACTIVE" && <p className="text-xs text-amber-700">account {r.user.status.toLowerCase()}</p>}</CardBody></Card>
      </div>
      <div className="mb-4 grid gap-4 sm:grid-cols-2">
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Field cash held (SR / DSR Receivable)</p><p className="mt-1 text-2xl font-semibold text-zinc-900">{formatBDT(held.toString())}</p><p className="text-xs text-zinc-500">Posted field collections not yet deposited, written off or offset.</p></CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Commission owed (Commission Payable)</p><p className="mt-1 text-2xl font-semibold text-zinc-900">{formatBDT(owed.toString())}</p></CardBody></Card>
      </div>
      <Card className="mb-4">
        <CardHeader title="Rep statement" action={<span className="text-xs text-zinc-500">Opening {formatBDT(statement.opening)} · closing {formatBDT(statement.closing)}</span>} />
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <FilterSelect name="account" label="Account" options={[{ value: "SR_RECEIVABLE", label: "SR / DSR Receivable (default)" }, { value: "COMMISSION_PAYABLE", label: "Commission Payable" }]} />
          <DateRange />
        </div>
        <Table>
          <THead><tr><Th>Date</Th><Th>Journal</Th><Th>Type</Th><Th>Narration</Th><Th align="right">Debit</Th><Th align="right">Credit</Th><Th align="right">Balance</Th></tr></THead>
          <TBody>
            {statement.lines.length === 0 && <EmptyRow colSpan={7}>No entries in this period.</EmptyRow>}
            {statement.lines.map((l, i) => (
              <tr key={`${l.entryNo}-${i}`}>
                <Td className="text-xs">{formatDate(l.date)}</Td>
                <Td className="font-mono text-xs">{l.entryNo}</Td>
                <Td className="text-xs">{SOURCE_TEXT[l.source] ?? l.source.toLowerCase().replace(/_/g, " ")}</Td>
                <Td className="max-w-md text-sm">{l.narration}</Td>
                <Td align="right">{Number(l.debit) ? formatBDT(l.debit) : ""}</Td>
                <Td align="right">{Number(l.credit) ? formatBDT(l.credit) : ""}</Td>
                <Td align="right">{formatBDT(l.balance)}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
        {statement.truncated && <p className="p-3 text-xs text-amber-700">Only the first 2,000 lines are shown. Narrow the dates to see the rest.</p>}
      </Card>
      <Card className="mb-4">
        <CardHeader title="Targets — last 12 months" action={<Link href="/sr/targets" className="text-sm text-brand-700 hover:underline">All targets</Link>} />
        <Table>
          <THead><tr><Th>Month</Th><Th align="right">Sales target</Th><Th align="right">Sales achieved</Th><Th align="right">%</Th><Th align="right">Collection target</Th><Th align="right">Collected</Th><Th align="right">%</Th><Th>Status</Th></tr></THead>
          <TBody>
            {targets.rows.length === 0 && <EmptyRow colSpan={8}>No targets or posted activity in the last 12 months.</EmptyRow>}
            {targets.rows.map((t) => (
              <tr key={t.month}>
                <Td className="text-xs"><Link href={`/sr/targets/detail?repId=${id}&month=${t.month}`} className="hover:text-brand-700 hover:underline">{monthLabel(t.month)}</Link></Td>
                <Td align="right">{t.salesTarget === null ? <span className="text-zinc-400">Not set</span> : formatBDT(t.salesTarget)}</Td>
                <Td align="right">{formatBDT(t.salesAchieved)}</Td>
                <Td align="right">{pct(t.salesPercent)}</Td>
                <Td align="right">{t.collectionTarget === null ? <span className="text-zinc-400">Not set</span> : formatBDT(t.collectionTarget)}</Td>
                <Td align="right">{formatBDT(t.collectionAchieved)}</Td>
                <Td align="right">{pct(t.collectionPercent)}</Td>
                <Td className="text-xs">{t.frozen ? `Frozen · ${t.statementNo}` : "Open"}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
      <Card className="mb-4">
        <CardHeader title="Assigned customers" />
        <Table>
          <THead><tr><Th>Customer</Th><Th>Mobile</Th><Th>Area</Th><Th>Since</Th><Th>Status</Th></tr></THead>
          <TBody>
            {customers.length === 0 && <EmptyRow colSpan={5}>No customer is assigned. Assign customers from each customer&apos;s page.</EmptyRow>}
            {customers.map((c) => (
              <tr key={c.id}>
                <Td><Link href={`/customers/${c.id}`} className="font-medium hover:text-brand-700 hover:underline">{c.name}</Link> <span className="font-mono text-xs text-zinc-500">{c.code}</span></Td>
                <Td className="text-xs">{c.mobile}</Td>
                <Td className="text-xs">{c.area ?? ""}</Td>
                <Td className="text-xs">{formatDate(c.since)}</Td>
                <Td><Badge tone={c.status === "ACTIVE" ? "green" : "gray"}>{c.status.toLowerCase()}</Badge></Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
      {r.type === "SR" && !scope && (
        <Card>
          <CardHeader title="DSRs under this SR" />
          <Table>
            <THead><tr><Th>DSR</Th><Th>Mobile</Th><Th align="right">Customers</Th><Th>Status</Th></tr></THead>
            <TBody>
              {team.rows.length === 0 && <EmptyRow colSpan={4}>No DSR works under this SR.</EmptyRow>}
              {team.rows.map((d) => (
                <tr key={d.id}>
                  <Td><Link href={`/sr/${d.id}`} className="font-medium hover:text-brand-700 hover:underline">{d.name}</Link> <span className="font-mono text-xs text-zinc-500">{d.code}</span></Td>
                  <Td className="text-xs">{d.mobile}</Td>
                  <Td align="right">{d.customers}</Td>
                  <Td><Badge tone={d.status === "ACTIVE" ? "green" : "gray"}>{d.status.toLowerCase()}</Badge></Td>
                </tr>
              ))}
            </TBody>
          </Table>
        </Card>
      )}
    </>
  );
}
