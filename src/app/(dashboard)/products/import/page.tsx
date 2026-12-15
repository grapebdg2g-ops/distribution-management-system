import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listImports } from "@/server/modules/imports/service";
import { listQuery } from "@/server/http/handler";
import { prisma } from "@/server/db";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { IMPORT_SPECS, type ImportTypeKey } from "@/lib/imports";
import { dbDateToISO, formatDateTime, todayISO } from "@/lib/dates";
import { ImportStatusBadge } from "./status";
import { UploadForm } from "./upload-form";

export const metadata = { title: "Data import" };

export default async function ImportPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("imports");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const [{ rows, total }, fy] = await Promise.all([listImports(q), prisma.financialYear.findFirst({ where: { isCurrent: true } })]);
  return (
    <>
      <PageHeader title="Data import" description="Load products, categories, customers, suppliers, opening stock and opening balances from Excel or CSV." />
      {can(auth, "imports", "CREATE") && <UploadForm defaultDate={fy ? dbDateToISO(fy.startDate) : todayISO()} />}
      <Card className="mt-4">
        <CardHeader title="Import history" />
        <Table>
          <THead><tr><Th>When</Th><Th>Type</Th><Th>File</Th><Th align="right">Rows</Th><Th align="right">Valid</Th><Th align="right">Duplicates</Th><Th align="right">Errors</Th><Th>Status</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={8}>No imports yet.</EmptyRow>}
            {rows.map((j) => (
              <tr key={j.id}>
                <Td className="text-xs">{formatDateTime(j.createdAt)}<br />{j.createdBy.fullName}</Td>
                <Td>{IMPORT_SPECS[j.type as ImportTypeKey].label}</Td>
                <Td><Link href={`/products/import/${j.id}`} className="text-brand-700 hover:underline">{j.fileName}</Link></Td>
                <Td align="right">{j.totalRows}</Td><Td align="right">{j.validRows}</Td><Td align="right">{j.duplicateRows}</Td><Td align="right">{j.errorRows}</Td>
                <Td><ImportStatusBadge status={j.status} /></Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/products/import" />
      </Card>
    </>
  );
}
