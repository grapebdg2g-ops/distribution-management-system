import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { scopeOf } from "@/server/modules/sr/scope";
import { getSale } from "@/server/modules/sales/service";
import { getCompany, getSettings } from "@/server/modules/settings/service";
import { AppError } from "@/server/errors";
import { AccessDenied } from "@/components/ui/page";
import { formatNumber } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { PrintControls } from "../../../print-controls";

export const metadata = { title: "Receipt" };

/** 80 mm thermal receipt (decision Q7), laid out with print CSS only — no printer driver needed. */
export default async function ReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("sales", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const s = await getSale(id, scopeOf(auth)).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  if (s.status === "DRAFT") notFound();
  const [company, settings] = await Promise.all([getCompany(), getSettings()]);
  const n = (v: { toString(): string } | string) => formatNumber(v.toString(), 2);
  const due = s.due ? Number(s.due.due) : 0;
  return (
    <div className="mx-auto p-4 print:p-0" style={{ width: "80mm" }}>
      <style>{"@page { size: 80mm auto; margin: 3mm; } @media print { body { background: #fff; } }"}</style>
      <PrintControls />
      <div className="receipt font-mono text-[11px] leading-snug text-black" data-testid="receipt">
        <div className="text-center">
          <div className="text-sm font-bold">{company.name}</div>
          {company.address && <div>{company.address}</div>}
          {company.mobile && <div>Mobile: {company.mobile}</div>}
          {settings["vat.enabled"] && company.binNo && <div>BIN: {company.binNo}</div>}
        </div>
        <Rule />
        <div className="flex justify-between"><span>Invoice</span><span>{s.invoiceNo}</span></div>
        <div className="flex justify-between"><span>Date</span><span>{formatDate(s.date)}</span></div>
        <div className="flex justify-between gap-2"><span>Customer</span><span className="text-right">{s.customer.name}</span></div>
        {s.status === "REVERSED" && <div className="text-center font-bold">*** REVERSED ***</div>}
        <Rule />
        {s.items.map((i) => (
          <div key={i.id} className="mb-1">
            <div>{i.product.name}</div>
            <div className="flex justify-between">
              <span>{formatNumber(i.qty.toString(), i.product.unit.allowDecimal ? 3 : 0)} {i.product.unit.shortName} × {n(i.rate)}{!i.discount.isZero() ? ` − ${n(i.discount)}` : ""}</span>
              <span>{n(i.lineTotal)}</span>
            </div>
          </div>
        ))}
        <Rule />
        <Row l="Subtotal" r={n(s.subtotal)} />
        {!s.invoiceDiscount.isZero() && <Row l="Discount" r={`-${n(s.invoiceDiscount)}`} />}
        {!s.vatAmount.isZero() && <Row l="VAT" r={n(s.vatAmount)} />}
        {!s.deliveryCharge.isZero() && <Row l="Delivery" r={n(s.deliveryCharge)} />}
        {!s.roundOff.isZero() && <Row l="Round-off" r={n(s.roundOff)} />}
        <div className="flex justify-between text-sm font-bold"><span>TOTAL (BDT)</span><span>{n(s.grandTotal)}</span></div>
        <Row l="Paid" r={n(s.paidAtSale)} />
        {due > 0 && <Row l="Due" r={n(s.due!.due)} />}
        <Rule />
        <div className="text-center">Thank you</div>
        <div className="text-center text-[9px]">Printed {formatDateTime(new Date())}</div>
      </div>
    </div>
  );
}

function Row({ l, r }: { l: string; r: string }) {
  return <div className="flex justify-between"><span>{l}</span><span>{r}</span></div>;
}
function Rule() {
  return <div className="my-1 border-t border-dashed border-black" />;
}
