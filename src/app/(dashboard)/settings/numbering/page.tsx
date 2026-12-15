import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { currentFinancialYear, listFinancialYears, listSequences } from "@/server/modules/settings/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td } from "@/components/ui/table";
import { FilterSelect } from "@/components/ui/filters";
import { DOC_TYPES, type DocType } from "@/lib/settings-registry";
import { EditSequence } from "./edit-sequence";

export const metadata = { title: "Invoice numbering" };

export default async function NumberingPage({ searchParams }: { searchParams: Promise<{ fy?: string }> }) {
  const { auth, allowed } = await pageAccess("settings");
  if (!allowed) return <AccessDenied />;
  const [{ fy: fyParam }, fys, current] = await Promise.all([searchParams, listFinancialYears(), currentFinancialYear()]);
  const fyId = fyParam ?? current?.id ?? fys[0]?.id;
  const seqs = fyId ? await listSequences(fyId) : [];
  const canEdit = can(auth, "settings", "EDIT");
  return (
    <>
      <PageHeader title="Invoice numbering" description="Gap-free numbers are issued per financial year when a document is posted. Numbers can be moved forward but never backwards." actions={<FilterSelect name="fy" label="Financial year" options={fys.map((f) => ({ value: f.id, label: f.name }))} />} />
      <Card>
        <Table>
          <THead><tr><Th>Document</Th><Th>Prefix</Th><Th align="right">Digits</Th><Th align="right">Next number</Th><Th>Next document no.</Th>{canEdit && <Th align="right"> </Th>}</tr></THead>
          <TBody>
            {seqs.map((s) => (
              <tr key={s.id}>
                <Td className="font-medium text-zinc-900">{DOC_TYPES[s.docType as DocType]?.label ?? s.docType}</Td>
                <Td className="font-mono text-xs">{s.prefix}</Td>
                <Td align="right">{s.padding}</Td>
                <Td align="right">{s.nextNumber}</Td>
                <Td className="font-mono text-xs">{s.prefix}{String(s.nextNumber).padStart(s.padding, "0")}</Td>
                {canEdit && <Td align="right"><EditSequence seq={{ id: s.id, label: DOC_TYPES[s.docType as DocType]?.label ?? s.docType, prefix: s.prefix, padding: s.padding, nextNumber: s.nextNumber }} /></Td>}
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
