import "server-only";
import path from "node:path";
import PDFDocument from "pdfkit";
import { displayValue, isNumeric, type ReportColumn, type ReportStamp, type ReportTable } from "./types";

/** Hind Siliguri (OFL 1.1, OD-26): one font with Bangla, Latin and ৳. */
export const PDF_FONT = path.join(process.cwd(), "assets/fonts/hind-siliguri/HindSiliguri-Regular.ttf");
export const PDF_FONT_BOLD = path.join(process.cwd(), "assets/fonts/hind-siliguri/HindSiliguri-Bold.ttf");

const graphemes = new Intl.Segmenter("bn", { granularity: "grapheme" });
const MARGIN = 30;
const PAD = 4;

/** Cutting and wrapping text to a width in the document's current font: between whole letters, never inside a conjunct. */
export function textTools(doc: InstanceType<typeof PDFDocument>) {
  const clean = (v: string) => v.replace(/\s+/g, " ").replace(/[\u0000-\u001f]/g, "");
  const fit = (raw: string, width: number) => {
    const v = clean(raw);
    if (doc.widthOfString(v) <= width + 0.01) return v; // the column may be exactly this wide
    const g = [...graphemes.segment(v)].map((x) => x.segment);
    let lo = 0, hi = g.length;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (doc.widthOfString(`${g.slice(0, mid).join("").trimEnd()}…`) <= width) lo = mid; else hi = mid - 1; }
    return `${g.slice(0, lo).join("").trimEnd()}…`;
  };
  const wrap = (raw: string, width: number) => {
    const lines: string[] = [];
    let line = "";
    for (const w of clean(raw).split(" ")) {
      const next = line ? `${line} ${w}` : w;
      if (line && doc.widthOfString(next) > width) { lines.push(line); line = w; } else line = next;
    }
    return [...lines, line].map((l) => fit(l, width));
  };
  return { clean, fit, wrap };
}

/**
 * An A4 table built from the data, never from HTML: header on the first page, column heads on every page, totals, notes
 * and "Page x of y". Text that does not fit its column is cut between whole letters with "…". Returns the file's bytes;
 * nothing is stored.
 */
export function reportPdf(t: ReportTable, s: ReportStamp, opts: { compress?: boolean } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const landscape = [t, ...(t.more ?? [])].some((x) => x.columns.length > 6);
    const doc = new PDFDocument({ size: "A4", layout: landscape ? "landscape" : "portrait", margin: 0, bufferPages: true, compress: opts.compress ?? true, font: PDF_FONT, info: { Title: `${t.title} — ${s.company}`, Author: s.company } });
    const chunks: Buffer[] = [];
    doc.on("data", (c) => chunks.push(c)); doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject);
    doc.registerFont("body", PDF_FONT).registerFont("bold", PDF_FONT_BOLD);
    const W = doc.page.width - 2 * MARGIN;
    const bottom = doc.page.height - MARGIN - 14;
    const { clean, fit, wrap } = textTools(doc);

    // Numbers are never cut: their columns are as wide as the widest value; text columns share the rest.
    const layout = (columns: ReportColumn[], cells: string[][], totals: string[] | null, bold: boolean) => {
      let size = 8.5;
      let widths: number[] = [];
      for (;;) {
        doc.fontSize(size);
        const need = columns.map((c, i) => {
          doc.font("bold");
          const label = Math.max(...c.label.split(" ").map((w) => doc.widthOfString(w)));
          const total = totals ? doc.widthOfString(totals[i]) : 0;
          doc.font(bold ? "bold" : "body");
          return Math.max(label, isNumeric(c.type) ? total : 0, ...cells.map((r) => doc.widthOfString(clean(r[i])))) + 2 * PAD;
        });
        const fixed = need.reduce((a, n, i) => a + (isNumeric(columns[i].type) ? n : 0), 0);
        const texts = need.reduce((a, n, i) => a + (isNumeric(columns[i].type) ? 0 : n), 0);
        const room = W - fixed;
        const textCols = columns.filter((c) => !isNumeric(c.type)).length;
        if (room >= Math.min(texts, textCols * 60) || size <= 5) {
          // Short text columns keep their full width; only those above an equal share of what is left give way.
          const order = need.map((n, i) => ({ n, i })).filter(({ i }) => !isNumeric(columns[i].type)).sort((p, q) => p.n - q.n);
          widths = [...need];
          let left = Math.max(room, textCols * 20);
          order.forEach(({ n, i }, k) => { widths[i] = Math.min(n, left / (order.length - k)); left -= widths[i]; });
          const spare = W - widths.reduce((a, b) => a + b, 0);
          if (spare > 0) widths = widths.map((w) => w + spare / widths.length);
          break;
        }
        size -= 0.5;
      }
      return { size, widths };
    };

    let y = MARGIN;
    let columns: ReportColumn[] = [];
    let size = 8.5, lineH = 0;
    let widths: number[] = [];
    const draw = (values: string[], font: "body" | "bold") => {
      doc.font(font).fontSize(size).fillColor("#18181b");
      let x = MARGIN;
      values.forEach((v, i) => {
        const w = widths[i] - 2 * PAD;
        const right = isNumeric(columns[i].type);
        const shown = right ? v : fit(v, w);
        if (shown) doc.text(shown, right ? x + PAD + w - doc.widthOfString(shown) : x + PAD, y, { lineBreak: false });
        x += widths[i];
      });
    };
    const heads = () => {
      doc.font("bold").fontSize(size);
      const labels = columns.map((c, i) => wrap(c.label, widths[i] - 2 * PAD + 0.5));
      const n = Math.max(...labels.map((l) => l.length));
      doc.rect(MARGIN, y - 2, W, n * lineH + 3).fill("#ede9fe");
      for (let k = 0; k < n; k++) { draw(labels.map((l) => l[k - (n - l.length)] ?? ""), "bold"); y += lineH; }
      y += 3;
    };
    const page = (h: number, withHeads = true) => { if (y + h > bottom) { doc.addPage(); y = MARGIN; if (withHeads) heads(); } };

    doc.font("bold").fontSize(14).fillColor("#18181b").text(fit(s.company, W), MARGIN, y, { lineBreak: false }); y += 20;
    doc.font("bold").fontSize(11).fillColor("#6d28d9").text(fit(t.title, W), MARGIN, y, { lineBreak: false }); y += 17;
    doc.font("body").fontSize(8.5).fillColor("#52525b");
    for (const l of wrap([...t.filters.map(([k, v]) => `${k}: ${v}`)].join("   ·   "), W)) { doc.text(l, MARGIN, y, { lineBreak: false }); y += 13; }
    doc.text(fit(`Generated by ${s.by} on ${s.at}`, W), MARGIN, y, { lineBreak: false }); y += 19;

    const table = (x: Pick<ReportTable, "columns" | "rows" | "totals" | "strong">) => {
      columns = x.columns;
      const cells = x.rows.map((r) => columns.map((c) => displayValue(r[c.key], c.type)));
      const totals = x.totals && columns.map((c) => displayValue(x.totals![c.key], c.type));
      const strong = new Set(x.strong);
      ({ size, widths } = layout(columns, cells, totals, strong.size > 0));
      lineH = size * 1.55;
      page(3 * lineH + 6, false); // the heads never stand alone at the foot of a page
      heads();
      if (!cells.length) { doc.font("body").fontSize(size).fillColor("#52525b").text("No data for these filters.", MARGIN + PAD, y, { lineBreak: false }); y += lineH; }
      cells.forEach((r, i) => {
        page(lineH);
        draw(r, strong.has(i) ? "bold" : "body"); y += lineH;
        doc.moveTo(MARGIN, y - 1.5).lineTo(MARGIN + W, y - 1.5).lineWidth(0.3).stroke("#e4e4e7");
      });
      if (totals) {
        page(lineH + 4);
        doc.moveTo(MARGIN, y).lineTo(MARGIN + W, y).lineWidth(0.8).stroke("#52525b"); y += 2;
        draw(totals, "bold"); y += lineH;
      }
    };
    table(t);
    for (const m of t.more ?? []) {
      y += 10; page(70, false);
      doc.font("bold").fontSize(10).fillColor("#6d28d9").text(fit(m.title, W), MARGIN, y, { lineBreak: false }); y += 17;
      table({ ...m, totals: null });
    }
    y += 6;
    for (const n of t.notes) {
      doc.font("body").fontSize(7.5);
      for (const l of wrap(n, W)) { page(11, false); doc.font("body").fontSize(7.5).fillColor("#52525b").text(l, MARGIN, y, { lineBreak: false }); y += 11; }
    }
    const { start, count } = doc.bufferedPageRange();
    for (let i = 0; i < count; i++) {
      doc.switchToPage(start + i);
      const foot = `Page ${i + 1} of ${count}`;
      doc.font("body").fontSize(7.5).fillColor("#71717a").text(foot, MARGIN + W - doc.widthOfString(foot), doc.page.height - MARGIN - 6, { lineBreak: false });
      doc.text(fit(`${s.company} · ${t.title}`, W - 80), MARGIN, doc.page.height - MARGIN - 6, { lineBreak: false });
    }
    doc.end();
  });
}
