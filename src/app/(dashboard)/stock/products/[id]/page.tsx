import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { productStockCard } from "@/server/modules/stock/service";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { DateRange } from "@/components/ui/filters";
import { formatBDT, formatNumber } from "@/lib/money";
import { formatDate, isValidISODate } from "@/lib/dates";
import { MOVEMENT_LABELS } from "../../labels";

export const metadata = { title: "Stock card" };

export default async function StockCardPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { allowed } = await pageAccess("stock");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const sp = await searchParams;
  const from = sp.from && isValidISODate(sp.from) ? sp.from : undefined;
  const to = sp.to && isValidISODate(sp.to) ? sp.to : undefined;
  const card = await productStockCard(id, from, to).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const p = card.product;
  const dp = p.unit.allowDecimal ? 3 : 0;
  const avg = Number(card.closing.qty) > 0 ? Number(card.closing.value) / Number(card.closing.qty) : 0;
  return (
    <>
      <PageHeader title={`Stock card: ${p.name}`} description={`${p.code} · unit ${p.unit.name}${Number(p.minStock) ? ` · minimum ${formatNumber(p.minStock.toString(), dp)}` : ""}`} />
      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Closing quantity</p><p className="mt-1 text-2xl font-semibold">{formatNumber(card.closing.qty, dp)} {p.unit.shortName}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Closing value</p><p className="mt-1 text-2xl font-semibold">{formatBDT(card.closing.value)}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs uppercase text-zinc-500">Average cost</p><p className="mt-1 text-2xl font-semibold">{formatNumber(String(avg), 4)}</p></CardBody></Card>
      </div>
      <Card>
        <CardHeader title="Movements" action={<DateRange />} />
        <Table>
          <THead><tr><Th>Date</Th><Th>Type</Th><Th>Document</Th><Th align="right">In</Th><Th align="right">Out</Th><Th align="right">Unit cost</Th><Th align="right">Value (৳)</Th><Th align="right">Balance</Th><Th align="right">Balance value</Th></tr></THead>
          <TBody>
            {from && <tr className="bg-zinc-50"><Td colSpan={7} className="text-xs font-medium">Opening on {formatDate(from)}</Td><Td align="right">{formatNumber(card.opening.qty, dp)}</Td><Td align="right">{formatBDT(card.opening.value, { symbol: false })}</Td></tr>}
            {card.rows.length === 0 && <EmptyRow colSpan={9}>No movements in this period.</EmptyRow>}
            {card.rows.map((m) => (
              <tr key={m.id}>
                <Td className="whitespace-nowrap">{formatDate(m.movementDate)}</Td>
                <Td className="text-xs">{MOVEMENT_LABELS[m.type] ?? m.type}</Td>
                <Td className="text-xs">{m.ref ? (m.ref.href ? <Link href={m.ref.href} className="text-brand-700 hover:underline">{m.ref.no}</Link> : m.ref.no) : m.sourceType}</Td>
                <Td align="right" className="text-emerald-700">{Number(m.qty) > 0 ? formatNumber(m.qty.toString(), dp) : ""}</Td>
                <Td align="right" className="text-red-600">{Number(m.qty) < 0 ? formatNumber(m.qty.abs().toString(), dp) : ""}</Td>
                <Td align="right">{formatNumber(m.unitCost.toString(), 4)}</Td>
                <Td align="right">{formatBDT(m.totalCost.toString(), { symbol: false })}</Td>
                <Td align="right" className="font-medium">{formatNumber(m.balanceQty, dp)}</Td>
                <Td align="right">{formatBDT(m.balanceValue, { symbol: false })}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
