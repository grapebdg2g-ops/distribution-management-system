/**
 * Purchase totals and landed-cost allocation. Pure and shared by the purchase form (live totals)
 * and the server (posting), so both always agree to the paisa.
 *
 *   lineTotal   = qty × rate − line discount                      (2 dp)
 *   netValue    = lineTotal − share of the invoice discount       (what the supplier charged)
 *   landedValue = netValue + share of the extra costs             (inventory value received)
 *
 * The invoice discount is always shared by line value. Extra costs (transport, labour …) are shared
 * by value or by quantity (setting). Each share is rounded to paisa and the last line takes the
 * remainder, so the shares add up exactly.
 */
import { D, cost, dec, money, type Dec, type DecimalInput } from "./money";

export type AllocationBasis = "BY_VALUE" | "BY_QUANTITY";

export interface CalcItem { qty: DecimalInput; rate: DecimalInput; discount?: DecimalInput }
export interface CalcCost { amount: DecimalInput; paidFromAccountId?: string | null }

export interface CalcLine { lineTotal: Dec; netValue: Dec; landedValue: Dec; landedUnitCost: Dec; discountShare: Dec; costShare: Dec }
export interface CalcResult {
  lines: CalcLine[];
  subtotal: Dec;
  discount: Dec;
  additionalCost: Dec;  // all extra costs
  supplierCosts: Dec;   // extra costs billed by the supplier (added to the payable)
  directCosts: Dec;     // extra costs paid directly from a money account
  grandTotal: Dec;      // payable to the supplier
  inventoryValue: Dec;  // Σ landedValue
  errors: string[];
}

/** Split `amount` over `weights` in proportion, rounded to paisa; the last share takes the remainder. */
export function allocate(amount: Dec, weights: Dec[]): Dec[] {
  const total = weights.reduce((a, w) => a.plus(w), new D(0));
  if (amount.isZero() || !weights.length) return weights.map(() => new D(0));
  const w = total.isZero() ? weights.map(() => new D(1)) : weights;
  const t = total.isZero() ? new D(weights.length) : total;
  let used = new D(0);
  return w.map((wi, i) => {
    if (i === w.length - 1) return amount.minus(used);
    const share = money(amount.times(wi).div(t));
    used = used.plus(share);
    return share;
  });
}

export function calcPurchase(items: CalcItem[], invoiceDiscount: DecimalInput, costs: CalcCost[], basis: AllocationBasis = "BY_VALUE"): CalcResult {
  const errors: string[] = [];
  const parsed = items.map((it, i) => {
    let q: Dec, r: Dec, d: Dec;
    try { q = dec(it.qty); r = dec(it.rate); d = money(dec(it.discount ?? 0)); } catch { errors.push(`Line ${i + 1}: enter valid numbers`); q = new D(0); r = new D(0); d = new D(0); }
    const gross = money(q.times(r));
    const bad = d.gt(gross);
    if (bad) errors.push(`Line ${i + 1}: discount is larger than the line amount`);
    return { q, lineTotal: money(gross.minus(d)), bad };
  });
  const subtotal = parsed.reduce((a, p) => a.plus(p.lineTotal), new D(0));
  let discount: Dec;
  try { discount = money(dec(invoiceDiscount)); } catch { discount = new D(0); errors.push("Invoice discount: enter a valid number"); }
  if (discount.gt(0) && discount.gt(subtotal)) errors.push("The invoice discount is larger than the subtotal");

  let supplierCosts = new D(0);
  let directCosts = new D(0);
  for (const c of costs) {
    let a: Dec;
    try { a = money(dec(c.amount)); } catch { errors.push("Extra cost: enter a valid amount"); continue; }
    if (c.paidFromAccountId) directCosts = directCosts.plus(a); else supplierCosts = supplierCosts.plus(a);
  }
  const additionalCost = supplierCosts.plus(directCosts);

  const discShares = allocate(discount, parsed.map((p) => p.lineTotal));
  const costShares = allocate(additionalCost, parsed.map((p) => (basis === "BY_QUANTITY" ? p.q : p.lineTotal)));
  const lines = parsed.map((p, i) => {
    const netValue = p.lineTotal.minus(discShares[i]);
    const landedValue = netValue.plus(costShares[i]);
    if (landedValue.lt(0) && !p.bad) errors.push(`Line ${i + 1}: the landed value would be negative`);
    return {
      lineTotal: p.lineTotal, netValue, landedValue, discountShare: discShares[i], costShare: costShares[i],
      landedUnitCost: p.q.gt(0) ? cost(landedValue.div(p.q)) : new D(0),
    };
  });
  const grandTotal = subtotal.minus(discount).plus(supplierCosts);
  const inventoryValue = lines.reduce((a, l) => a.plus(l.landedValue), new D(0));
  return { lines, subtotal, discount, additionalCost, supplierCosts, directCosts, grandTotal, inventoryValue, errors };
}

/** Value of `part` units out of `whole`, where the last units take whatever value remains (no residue). */
export function proportional(totalValue: DecimalInput, wholeQty: DecimalInput, alreadyQty: DecimalInput, alreadyValue: DecimalInput, partQty: DecimalInput): Dec {
  const whole = dec(wholeQty);
  const after = dec(alreadyQty).plus(dec(partQty));
  if (after.gte(whole)) return money(dec(totalValue).minus(dec(alreadyValue)));
  return money(dec(totalValue).times(dec(partQty)).div(whole));
}
