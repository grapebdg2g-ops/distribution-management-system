import "server-only";
import { prisma } from "../../db";
import { D, dec, moneyStr, sum, type Dec } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { ageBucket } from "@/lib/sales-calc";
import type { ReportRow, ReportTable } from "../../reports/types";
import { dueList } from "../customers/service";
import { purchaseDues } from "../purchases/service";
import { reportDay, type ReportQuery } from "./filters";
import { byName, col, totalRow } from "./table";

/** Receivables and supplier dues with ageing on one day (plan §4). Balances are the AR / AP ledger's; ageing is by document date. */
const AGE = [col("d0_30", "0–30 days (৳)", "money"), col("d31_60", "31–60 days (৳)", "money"), col("d61_90", "61–90 days (৳)", "money"), col("d90p", "90+ days (৳)", "money")];
const REST = [col("other", "Opening / other (৳)", "money"), col("advance", "Advance (৳)", "money"), col("balance", "Balance (৳)", "money")];
const PARTS = [...AGE, ...REST].map((c) => c.key);

export type ReceivableGroup = "customer" | "rep" | "area";

export async function receivablesReport(group: ReceivableGroup, title: string, q: ReportQuery): Promise<ReportTable> {
  const asOf = reportDay(q);
  const dues = await dueList({ asOf });
  const info = new Map((await prisma.customer.findMany({
    where: { id: { in: dues.rows.map((r) => r.customerId) } },
    select: { id: true, areaId: true, areaRef: { select: { name: true } }, assignments: { where: { endedAt: null }, select: { repId: true, rep: { select: { code: true, employee: { select: { name: true } } } } } } },
  })).map((c) => [c.id, { areaId: c.areaId, area: c.areaRef?.name ?? null, rep: c.assignments[0] ?? null }]));
  const list = dues.rows.map((r) => ({ r, at: info.get(r.customerId)! })).filter(({ at }) => (!q.areaId || at.areaId === q.areaId) && (!q.repId || at.rep?.repId === q.repId));

  let rows: ReportRow[];
  if (group === "customer") {
    rows = list.map(({ r, at }) => ({ code: r.code, name: r.name, mobile: r.mobile, area: at.area, rep: at.rep?.rep.employee.name ?? null, ...Object.fromEntries(PARTS.map((k) => [k, r[k as "balance"]])) }));
  } else {
    const acc = new Map<string, { code: string | null; name: string; customers: number; v: Record<string, Dec> }>();
    for (const { r, at } of list) {
      const key = (group === "rep" ? at.rep?.repId : at.areaId) ?? "";
      const name = group === "rep" ? (at.rep?.rep.employee.name ?? "No SR / DSR") : (at.area ?? "No area");
      const x = acc.get(key) ?? { code: group === "rep" ? (at.rep?.rep.code ?? null) : null, name, customers: 0, v: Object.fromEntries(PARTS.map((k) => [k, new D(0)])) };
      x.customers++;
      for (const k of PARTS) x.v[k] = x.v[k].plus(dec(r[k as "balance"]));
      acc.set(key, x);
    }
    rows = [...acc.values()].map((x) => ({ code: x.code, name: x.name, customers: String(x.customers), ...Object.fromEntries(PARTS.map((k) => [k, moneyStr(x.v[k])])) }));
  }
  rows.sort(byName);
  const columns = [
    ...(group === "area" ? [] : [col("code", "Code")]),
    col("name", { customer: "Customer", rep: "SR / DSR", area: "Area" }[group]),
    ...(group === "customer" ? [col("mobile", "Mobile"), col("area", "Area"), col("rep", "SR / DSR")] : [col("customers", "Customers", "qty")]),
    ...AGE, ...REST,
  ];
  return {
    title, columns, rows, totals: totalRow(rows, columns, ["customers"]), filters: [["As at", formatDate(asOf)]],
    notes: [
      "Balances are the customers' ledger balances on that day. Ageing is by invoice date.",
      "Opening / other is the part of a balance that is not on an open invoice, such as an opening balance. Advance is money received above the open invoices.",
      "SR / DSR and area are the customer's today, whoever made the invoice.",
    ],
    fileName: `receivables-by-${group}-${asOf}`,
  };
}

export async function supplierDuesReport(title: string, q: ReportQuery): Promise<ReportTable> {
  const asOf = reportDay(q);
  const balances = await prisma.$queryRaw<{ supplierId: string; bal: string }[]>`
    SELECT l."supplierId", SUM(l."credit" - l."debit")::text AS bal
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
    WHERE c."systemKey" = 'AP' AND l."supplierId" IS NOT NULL AND l."date" <= ${asOf}::date
    GROUP BY l."supplierId" HAVING SUM(l."credit" - l."debit") <> 0`;
  const open = Map.groupBy((await purchaseDues(prisma, { asOf })).filter((d) => d.dueDec.gt(0)), (d) => d.supplierId);
  const bal = new Map(balances.map((b) => [b.supplierId, b.bal]));
  const suppliers = await prisma.supplier.findMany({ where: { id: { in: [...new Set([...bal.keys(), ...open.keys()])] } }, select: { id: true, code: true, companyName: true, mobile: true } });
  const rows: ReportRow[] = suppliers.map((s) => {
    const mine = open.get(s.id) ?? [];
    const age = (k: string) => moneyStr(sum(mine.filter((d) => ageBucket(d.date, asOf) === k).map((d) => d.due)));
    const balance = dec(bal.get(s.id) ?? "0");
    const diff = balance.minus(sum(mine.map((d) => d.due)));
    return { code: s.code, name: s.companyName, mobile: s.mobile, ...Object.fromEntries(AGE.map((c) => [c.key, age(c.key)])), other: moneyStr(diff.gt(0) ? diff : 0), advance: moneyStr(diff.lt(0) ? diff.neg() : 0), balance: moneyStr(balance) };
  }).sort(byName);
  const columns = [col("code", "Code"), col("name", "Supplier"), col("mobile", "Mobile"), ...AGE, ...REST];
  return {
    title, columns, rows, totals: totalRow(rows, columns), filters: [["As at", formatDate(asOf)]],
    notes: [
      "Balances are the suppliers' ledger balances on that day: positive is what we owe. Ageing is by purchase date.",
      "Opening / other is the part of a balance that is not on an open purchase, such as an opening balance. Advance is money paid above the open purchases.",
    ],
    fileName: `supplier-dues-${asOf}`,
  };
}
