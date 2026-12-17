import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { getRep, listReps } from "@/server/modules/sr/service";
import { repCustomers } from "@/server/modules/sr/assignments";
import { scopeOf } from "@/server/modules/sr/scope";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/dates";
import { RepDialog } from "../rep-dialog";
import { LinkUserDialog } from "./link-user";

export const metadata = { title: "SR / DSR" };

/** SR/DSR profile (M1): area, supervisor, self-service login, assigned customers and (an SR) its DSRs. */
export default async function RepPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("sr", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const scope = scopeOf(auth);
  const r = await getRep(id, scope).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const [customers, team] = await Promise.all([
    repCustomers(id),
    r.type === "SR" && !scope ? listReps({ page: 1, pageSize: 200, dir: "asc", supervisorId: id }) : Promise.resolve({ rows: [], total: 0 }),
  ]);
  const canEdit = can(auth, "sr", "EDIT") && !scope;
  return (
    <>
      <PageHeader title={`${r.name} (${r.code})`}
        description={<><Badge tone={r.type === "SR" ? "brand" : "blue"}>{r.type}</Badge> <Badge tone={r.status === "ACTIVE" ? "green" : "gray"}>{r.status.toLowerCase()}</Badge> · {r.mobile}</>}
        actions={<div className="flex gap-2">
          {!scope && <Link href="/sr" className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">All SR / DSRs</Link>}
          {canEdit && <LinkUserDialog repId={r.id} repName={r.name} current={r.user ? { id: r.user.id, username: r.user.username } : null} />}
          {canEdit && <RepDialog rep={{ id: r.id, code: r.code, name: r.name, type: r.type, mobile: r.mobile, status: r.status, areaId: r.areaId ?? "", supervisorId: r.supervisorId ?? "" }} />}
        </div>} />
      <div className="mb-4 grid gap-4 sm:grid-cols-4">
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Area</p><p className="mt-1 text-lg font-semibold text-zinc-900">{r.areaName ?? "—"}</p>{r.areaActive === false && <p className="text-xs text-amber-700">area inactive</p>}</CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Supervisor</p><p className="mt-1 text-lg font-semibold text-zinc-900">{r.type === "SR" ? "— (SR)" : r.supervisorName ?? "None"}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Assigned customers</p><p className="mt-1 text-2xl font-semibold text-zinc-900">{r.customers}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Self-service login</p><p className="mt-1 text-lg font-semibold text-zinc-900">{r.user ? r.user.username : "Not linked"}</p>{r.user && r.user.status !== "ACTIVE" && <p className="text-xs text-amber-700">account {r.user.status.toLowerCase()}</p>}</CardBody></Card>
      </div>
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
