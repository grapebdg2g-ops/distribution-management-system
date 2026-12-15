/**
 * Purchase totals and landed-cost allocation. Pure and shared by the purchase form (live totals)
 * and the server (posting), so both always agree to the paisa.
 *
 *   lineTotal   = qty × rate − line discount                      (2 dp)
 *   netValue    = lineTotal − share of the invoice discount       (what the supplier charged)
 *   landedValue = netValue + share of the extra costs             (inventory value received)
 *
 * The invoice discount is always shared by line value. Extra costs (transport, labour …) are shared
 * by value or by quantity (setting). Shares are whole paisa and add up exactly (see allocate).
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

/**
 * Split `amount` over `weights` in proportion, to the paisa, so the shares add up exactly.
 * Largest-remainder method: every share is first rounded down, then the leftover paisa go one each
 * to the lines with the largest fractions (ties: the later line). No share is ever negative, and a
 * line of zero weight (e.g. free goods when splitting by value) gets nothing while others have weight.
 */
export function allocate(amount: Dec, weights: Dec[]): Dec[] {
  if (amount.isZero() || !weights.length) return weights.map(() => new D(0));
  if (amount.lt(0)) return allocate(amount.negated(), weights).map((s) => s.negated());
  const total = weights.reduce((a, w) => a.plus(w), new D(0));
  const w = total.gt(0) ? weights.map((x) => (x.gt(0) ? x : new D(0))) : weights.map(() => new D(1));
  const t = w.reduce((a, x) => a.plus(x), new D(0));
  const paisa = amount.times(100);
  const exact = w.map((x) => paisa.times(x).div(t));
  const shares = exact.map((e) => e.floor());
  let left = paisa.minus(shares.reduce((a, x) => a.plus(x), new D(0))).toNumber(); // < number of lines
  const order = exact.map((e, i) => ({ i, frac: e.minus(e.floor()) })).filter((o) => w[o.i].gt(0))
    .sort((a, b) => b.frac.comparedTo(a.frac) || b.i - a.i);
  for (const o of order) { if (left <= 0) break; shares[o.i] = shares[o.i].plus(1); left--; }
  return shares.map((s) => s.div(100));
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

/**
 * Value of `part` units of a line worth `totalValue` for `wholeQty` units, when `alreadyQty` units
 * (worth `alreadyValue`) were taken before. Rounded on the running total, so successive partial
 * returns never add up to more than the line, never go negative, and the last units take exactly
 * what is left.
 */
export function proportional(totalValue: DecimalInput, wholeQty: DecimalInput, alreadyQty: DecimalInput, alreadyValue: DecimalInput, partQty: DecimalInput): Dec {
  const whole = dec(wholeQty);
  const total = dec(totalValue);
  const before = dec(alreadyValue);
  const remaining = D.max(money(total.minus(before)), 0);
  const after = dec(alreadyQty).plus(dec(partQty));
  if (after.gte(whole)) return remaining;
  const share = money(total.times(after).div(whole)).minus(before);
  return D.min(D.max(share, 0), remaining);
}
