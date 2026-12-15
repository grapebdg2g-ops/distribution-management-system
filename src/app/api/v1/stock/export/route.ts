import { z } from "zod";
import { handler, listQuery } from "@/server/http/handler";
import { allStock } from "@/server/modules/stock/service";
import { csvLine } from "@/lib/imports";

const q = listQuery.extend({ categoryId: z.string().optional(), brandId: z.string().optional(), state: z.string().optional(), asOf: z.string().optional() });

/** Stock valuation as CSV (opens in Excel). */
export const GET = handler({ permission: ["stock", "EXPORT"], query: q }, async ({ query }) => {
  const { rows, totals, asOf } = await allStock(query);
  const lines = [
    csvLine(["Code", "Product", "Category", "Brand", "Unit", "Quantity", "Average Cost", "Stock Value", "Min Stock", "Last Movement"]),
    ...rows.map((r) => csvLine([r.code, r.name, r.category ?? "", r.brand ?? "", r.unit, r.qty, r.avgCost, r.value, r.minStock, r.lastMovement ?? ""])),
    csvLine(["", "Total", "", "", "", totals.qty, "", totals.value, "", ""]),
  ];
  const name = `stock-valuation-${asOf ?? "current"}.csv`;
  return new Response("\uFEFF" + lines.join("\r\n") + "\r\n", {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" },
  });
});
