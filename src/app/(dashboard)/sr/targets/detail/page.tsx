import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { scopeOf } from "@/server/modules/sr/scope";
import { achievementDetail } from "@/server/modules/sr/targets";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { monthLabel } from "@/lib/target-calc";

export const metadata = { title: "Target achievement details" };

const KIND: Record<string, string> = {
  INVOICE: "Invoice", INVOICE_REVERSAL: "Invoice reversed", RETURN: "Sales return", ALLOCATION: "Collection allocated", COLLECTION_REVERSAL: "Collection reversed",
};

/** Drill-down: the posted documents behind one SR / DSR's achievement for one month (scoped for self-service, T7). */
export default async function TargetDetailPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("sr", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const sp = await searchParams;
  const d = await achievementDetail({ repId: sp.repId, month: sp.month }, scopeOf(auth)).catch((e) => {
    if (e instanceof AppError && (e.code === "NOT_FOUND" || e.code === "VALIDATION_ERROR")) notFound();
    throw e;
  });
  const sales = d.lines.filter((l) => l.measure === "SALES");
  const coll = d.lines.filter((l) => l.measure === "COLLECTIONS");
  const doc = (l: (typeof d.lines)[number]) => {
    if (l.kind === "RETURN") return <Link href={`/sales/returns/${l.returnId}`} className="font-mono text-xs text-brand-700 hover:underline">{l.returnNo}</Link>;
    if (l.paymentId) {
      const href = l.fieldCollectionId ? `/sr/field-collections/${l.fieldCollectionId}` : `/sales/collections/${l.paymentId}`;
      return <Link href={href} className="font-mono text-xs text-brand-700 hover:underline">{l.receiptNo}</Link>;
    }
    return null;
  };
  const section = (title: string, total: string, rows: typeof d.lines) => (
    <Card className="mb-4">
      <CardHeader title={title} action={<span className="text-sm font-semibold text-zinc-900">{formatBDT(total)}</span>} />
      <Table>
        <THead><tr><Th>Date</Th><Th>What</Th><Th>Invoice</Th><Th>Customer</Th><Th>Document</Th><Th align="right">Amount</Th></tr></THead>
        <TBody>
          {rows.length === 0 && <EmptyRow colSpan={6}>Nothing posted in this month.</EmptyRow>}
          {rows.map((l, i) => (
            <tr key={`${l.kind}-${l.saleId}-${l.paymentId ?? ""}-${l.returnId ?? ""}-${i}`}>
              <Td className="text-xs">{formatDate(l.date)}</Td>
              <Td className="text-xs">{KIND[l.kind]}</Td>
              <Td><Link href={`/sales/${l.saleId}`} className="font-mono text-xs text-brand-700 hover:underline">{l.invoiceNo}</Link></Td>
              <Td className="text-xs">{l.customerName}</Td>
              <Td>{doc(l)}</Td>
              <Td align="right" className={Number(l.amount) < 0 ? "text-red-700" : ""}>{formatBDT(l.amount)}</Td>
            </tr>
          ))}
        </TBody>
      </Table>
    </Card>
  );
  return (
    <>
      <PageHeader title={`${d.rep.name} (${d.rep.code}) — ${monthLabel(d.month)}`} description="The posted documents behind this month's achievement. Each counts on its own date."
        actions={<Link href={`/sr/targets?month=${d.month}`} className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">Back to targets</Link>} />
      {section("Sales achievement", d.salesAchieved, sales)}
      {section("Collection achievement", d.collectionAchieved, coll)}
    </>
  );
}
