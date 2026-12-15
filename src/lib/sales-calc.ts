/**
 * Sales invoice maths (WORKFLOWS §5.2, PHASE3_PLAN §2.3). All Decimal, half-up to 2 dp at each step.
 *   lineTotal = qty × rate − item discount
 *   share     = the line's part of the invoice discount (largest remainder, by line total)
 *   net       = lineTotal − share              (net unit price = net / qty, used for the below-cost rule)
 *   VAT       = net × vatRate% (only when VAT is enabled)
 *   grand     = subtotal − invoice discount + VAT + delivery charge ± round-off
 */
import { D, dec, money, moneyStr, type Dec, type DecimalInput } from "./money";
import { allocate } from "./purchase-calc";

export type SaleLineIn = { qty: DecimalInput; rate: DecimalInput; discount?: DecimalInput; vatRate?: DecimalInput };
export type SaleCalcOpts = {
  invoiceDiscount?: DecimalInput; deliveryCharge?: DecimalInput; roundOff?: DecimalInput;
  vatEnabled?: boolean; maxItemDiscountPercent?: DecimalInput; maxInvoiceDiscountPercent?: DecimalInput; roundOffLimit?: DecimalInput;
};
export type SaleLineCalc = { gross: Dec; discount: Dec; lineTotal: Dec; share: Dec; net: Dec; vatAmount: Dec; netUnit: Dec };

export function calcSale(lines: SaleLineIn[], o: SaleCalcOpts = {}) {
  const errors: string[] = [];
  const out: SaleLineCalc[] = lines.map((l, i) => {
    const q = dec(l.qty);
    const gross = money(q.times(dec(l.rate)));
    const discount = money(dec(l.discount ?? 0));
    if (q.lte(0)) errors.push(`Line ${i + 1}: quantity must be greater than zero`);
    if (dec(l.rate).lt(0)) errors.push(`Line ${i + 1}: rate cannot be negative`);
    if (discount.lt(0)) errors.push(`Line ${i + 1}: discount cannot be negative`);
    if (discount.gt(gross)) errors.push(`Line ${i + 1}: discount cannot exceed the line value`);
    if (o.maxItemDiscountPercent !== undefined && gross.gt(0) && discount.gt(money(gross.times(dec(o.maxItemDiscountPercent)).div(100)))) {
      errors.push(`Line ${i + 1}: discount is above the allowed ${dec(o.maxItemDiscountPercent).toString()}%`);
    }
    return { gross, discount, lineTotal: gross.minus(discount), share: new D(0), net: new D(0), vatAmount: new D(0), netUnit: new D(0) };
  });
  const subtotal = out.reduce((a, l) => a.plus(l.lineTotal), new D(0));
  const invoiceDiscount = money(dec(o.invoiceDiscount ?? 0));
  if (invoiceDiscount.lt(0)) errors.push("Invoice discount cannot be negative");
  if (invoiceDiscount.gt(subtotal)) errors.push("Invoice discount cannot exceed the subtotal");
  if (o.maxInvoiceDiscountPercent !== undefined && subtotal.gt(0) && invoiceDiscount.gt(money(subtotal.times(dec(o.maxInvoiceDiscountPercent)).div(100)))) {
    errors.push(`Invoice discount is above the allowed ${dec(o.maxInvoiceDiscountPercent).toString()}%`);
  }
  const shares = invoiceDiscount.gt(0) && invoiceDiscount.lte(subtotal) ? allocate(invoiceDiscount, out.map((l) => l.lineTotal)) : out.map(() => new D(0));
  let vat = new D(0);
  out.forEach((l, i) => {
    l.share = shares[i];
    l.net = l.lineTotal.minus(l.share);
    l.vatAmount = o.vatEnabled ? money(l.net.times(dec(lines[i].vatRate ?? 0)).div(100)) : new D(0);
    l.netUnit = dec(lines[i].qty).gt(0) ? l.net.div(dec(lines[i].qty)) : new D(0);
    vat = vat.plus(l.vatAmount);
  });
  const deliveryCharge = money(dec(o.deliveryCharge ?? 0));
  if (deliveryCharge.lt(0)) errors.push("Delivery charge cannot be negative");
  const roundOff = money(dec(o.roundOff ?? 0));
  const limit = o.roundOffLimit === undefined ? new D(10) : dec(o.roundOffLimit);
  if (roundOff.abs().gt(limit)) errors.push(`Round-off must be within ±৳${moneyStr(limit)}`);
  const grandTotal = subtotal.minus(invoiceDiscount).plus(vat).plus(deliveryCharge).plus(roundOff);
  if (grandTotal.lt(0)) errors.push("The invoice total cannot be negative");
  return { lines: out, subtotal, invoiceDiscount, vatAmount: vat, deliveryCharge, roundOff, grandTotal, errors };
}

/** A line is below cost when its net value is less than qty × unit cost (net unit price < WAC). */
export function isBelowCost(net: DecimalInput, qty: DecimalInput, unitCost: DecimalInput) {
  return dec(net).lt(dec(qty).times(dec(unitCost)));
}

/** Loss per unit (WAC − net unit price), 4 dp, never negative. */
export function lossPerUnit(net: DecimalInput, qty: DecimalInput, unitCost: DecimalInput) {
  const l = dec(unitCost).minus(dec(net).div(dec(qty)));
  return l.gt(0) ? l.toDecimalPlaces(4, D.ROUND_UP) : new D(0);
}

/** Ageing buckets by invoice date (0–30, 31–60, 61–90, 90+ days). */
export function ageBucket(invoiceDate: Date | string, asOf: string): "d0_30" | "d31_60" | "d61_90" | "d90p" {
  const d = typeof invoiceDate === "string" ? invoiceDate.slice(0, 10) : invoiceDate.toISOString().slice(0, 10);
  const days = Math.round((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`)) / 86_400_000);
  if (days <= 30) return "d0_30";
  if (days <= 60) return "d31_60";
  if (days <= 90) return "d61_90";
  return "d90p";
}
