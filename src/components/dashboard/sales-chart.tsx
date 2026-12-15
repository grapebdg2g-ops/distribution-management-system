"use client";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Table as TableIcon, BarChart3 } from "lucide-react";
import { formatBDT, formatNumber, type NumberFormatStyle } from "@/lib/money";

/**
 * Single-series column chart (one hue: --series-1, validated on white). 24px max bar,
 * 4px rounded data end, recessive grid, hover tooltip, and a table view toggle.
 */
export function SalesChart({ data, xLabel, numberStyle, emptyText }: {
  data: { label: string; tooltipLabel: string; value: string }[];
  xLabel: string;
  numberStyle: NumberFormatStyle;
  emptyText: string;
}) {
  const [asTable, setAsTable] = useState(false);
  const rows = data.map((d) => ({ ...d, n: Number(d.value) })); // Number() only for plotting geometry, never for money math
  const empty = rows.every((r) => r.n === 0);
  const compact = (v: number) => (Math.abs(v) >= 100000 ? `${formatNumber(v / 100000, 1)}L` : Math.abs(v) >= 1000 ? `${formatNumber(v / 1000, 0)}K` : formatNumber(v, 0));

  return (
    <div>
      <div className="mb-2 flex justify-end">
        <button type="button" onClick={() => setAsTable(!asTable)} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-100">
          {asTable ? <><BarChart3 className="h-3.5 w-3.5" />Chart view</> : <><TableIcon className="h-3.5 w-3.5" />Table view</>}
        </button>
      </div>
      {asTable ? (
        <div className="max-h-64 overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-white"><tr><th className="py-1 text-left font-medium text-zinc-500">{xLabel}</th><th className="py-1 text-right font-medium text-zinc-500">Sales</th></tr></thead>
            <tbody>{rows.map((r) => <tr key={r.label} className="border-t border-zinc-100"><td className="py-1">{r.tooltipLabel}</td><td className="num py-1 text-right">{formatBDT(r.value, { style: numberStyle })}</td></tr>)}</tbody>
          </table>
        </div>
      ) : empty ? (
        <div className="flex h-56 items-center justify-center rounded-lg border border-dashed border-zinc-200 text-sm text-zinc-500">{emptyText}</div>
      ) : (
        <div className="h-56" role="img" aria-label={`${xLabel} sales chart`}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap="20%">
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: "var(--grid)" }} tick={{ fontSize: 11, fill: "var(--text-secondary)" }} interval="preserveStartEnd" minTickGap={12} />
              <YAxis tickLine={false} axisLine={false} width={48} tick={{ fontSize: 11, fill: "var(--text-secondary)" }} tickFormatter={compact} />
              <Tooltip
                cursor={{ fill: "rgba(109,40,217,0.06)" }}
                content={({ active, payload }) => {
                  if (!active || !payload?.length) return null;
                  const p = payload[0].payload as (typeof rows)[number];
                  return (
                    <div className="rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs shadow-md">
                      <p className="text-zinc-500">{p.tooltipLabel}</p>
                      <p className="num mt-0.5 text-sm font-semibold text-zinc-900">{formatBDT(p.value, { style: numberStyle })}</p>
                    </div>
                  );
                }}
              />
              <Bar dataKey="n" fill="var(--series-1)" radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
