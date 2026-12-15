/**
 * Money & quantity helpers. NEVER use JavaScript `number` arithmetic for money.
 * All values are decimal.js instances; they cross the API boundary as strings.
 */
import Decimal from "decimal.js";

// Dedicated Decimal clone so global config changes elsewhere cannot affect us.
export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Dec = InstanceType<typeof D>;

export type DecimalInput = Dec | Decimal | string | number | { toString(): string };

export const MONEY_DP = 2;
export const COST_DP = 4;
export const QTY_DP = 3;

/** Parse any decimal-ish input. Numbers are accepted only if they are safe integers or come from literals. */
export function dec(v: DecimalInput | null | undefined): Dec {
  if (v === null || v === undefined || v === "") return new D(0);
  if (v instanceof D) return v;
  const s = typeof v === "string" ? v.trim().replace(/,/g, "") : v.toString();
  if (!/^-?\d+(\.\d+)?$/.test(s) && !/^-?\d+(\.\d+)?e[-+]?\d+$/i.test(s)) {
    throw new Error(`Invalid decimal value: "${s}"`);
  }
  return new D(s);
}

/** Round to paisa (2 dp, half-up). */
export const money = (v: DecimalInput) => dec(v).toDecimalPlaces(MONEY_DP, D.ROUND_HALF_UP);
/** Round a unit cost (4 dp, half-up). */
export const cost = (v: DecimalInput) => dec(v).toDecimalPlaces(COST_DP, D.ROUND_HALF_UP);
/** Round a quantity (3 dp, half-up). */
export const qty = (v: DecimalInput) => dec(v).toDecimalPlaces(QTY_DP, D.ROUND_HALF_UP);

/** Fixed-scale string for storage / transport: "1250.50". */
export const moneyStr = (v: DecimalInput) => money(v).toFixed(MONEY_DP);
export const costStr = (v: DecimalInput) => cost(v).toFixed(COST_DP);
export const qtyStr = (v: DecimalInput) => qty(v).toFixed(QTY_DP);

export function sum(values: DecimalInput[]): Dec {
  return values.reduce<Dec>((acc, v) => acc.plus(dec(v)), new D(0));
}

export type NumberFormatStyle = "international" | "south_asian";

/** Group an integer string: international 1,234,567 — south asian 12,34,567. */
function groupDigits(int: string, style: NumberFormatStyle): string {
  if (style === "international" || int.length <= 3) return int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const last3 = int.slice(-3);
  const rest = int.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${rest},${last3}`;
}

export function formatNumber(v: DecimalInput, dp = MONEY_DP, style: NumberFormatStyle = "international"): string {
  const d = dec(v).toDecimalPlaces(dp, D.ROUND_HALF_UP);
  const neg = d.isNegative() && !d.isZero();
  const [int, frac] = d.abs().toFixed(dp).split(".");
  return `${neg ? "-" : ""}${groupDigits(int, style)}${frac ? `.${frac}` : ""}`;
}

/** BDT display: "৳ 1,250.50" (negative: "-৳ 1,250.50"). */
export function formatBDT(v: DecimalInput, opts: { symbol?: boolean; style?: NumberFormatStyle } = {}): string {
  const { symbol = true, style = "international" } = opts;
  const d = money(v);
  const body = formatNumber(d.abs(), MONEY_DP, style);
  const sign = d.isNegative() && !d.isZero() ? "-" : "";
  return symbol ? `${sign}৳ ${body}` : `${sign}${body}`;
}
