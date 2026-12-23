import "server-only";
import PDFDocument from "pdfkit";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { PDF_FONT, PDF_FONT_BOLD, textTools } from "../../reports/pdf";
import type { Payslip } from "./reports";

const n = (v: string) => formatBDT(v, { symbol: false });
const M = 43; // 15 mm, as on the printed page

/** The payslip page as an A4 PDF, built from the same data (S14, OD-12). Returns the bytes; nothing is stored. */
export function payslipPdf(p: Payslip, company: { name: string; address?: string | null }, opts: { compress?: boolean } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 0, compress: opts.compress ?? true, font: PDF_FONT, info: { Title: `Payslip — ${p.sheet.monthLabel}`, Author: company.name } });
    const chunks: Buffer[] = [];
    doc.on("data", (c) => chunks.push(c)); doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject);
    doc.registerFont("body", PDF_FONT).registerFont("bold", PDF_FONT_BOLD);
    const { fit, wrap } = textTools(doc);
    const W = doc.page.width - 2 * M;
    const bottom = doc.page.height - M;
    let y = M;
    const room = (h: number) => { if (y + h > bottom) { doc.addPage(); y = M; } };
    type Style = { size?: number; bold?: boolean; color?: string; align?: "left" | "right" | "center" };
    const put = (raw: string, x: number, width: number, { size = 10, bold = false, color = "#18181b", align = "left" }: Style = {}) => {
      doc.font(bold ? "bold" : "body").fontSize(size).fillColor(color);
      const v = align === "right" ? raw : fit(raw, width); // amounts are never cut
      const w = doc.widthOfString(v);
      doc.text(v, align === "right" ? x + width - w : align === "center" ? x + (width - w) / 2 : x, y, { lineBreak: false });
    };
    const rule = (weight = 0.4, color = "#d4d4d8") => { doc.moveTo(M, y).lineTo(M + W, y).lineWidth(weight).stroke(color); y += 4; };
    /** Left text wrapped as far as needed, the amount on its first line. */
    const line = (label: string, amount: string, style: Style & { indent?: number } = {}) => {
      doc.font(style.bold ? "bold" : "body").fontSize(10);
      const lines = wrap(label, W - 130 - (style.indent ?? 0));
      room(lines.length * 15 + 4);
      lines.forEach((l, i) => { put(l, M + (style.indent ?? 0), W - 130, style); if (i === 0) put(amount, M + W - 120, 120, { ...style, color: undefined, align: "right" }); y += 15; });
      rule();
    };

    put(company.name, M, W, { size: 14, bold: true, align: "center" }); y += 20;
    if (company.address) { put(company.address, M, W, { size: 9, align: "center" }); y += 15; }
    y += 4; put(`Payslip — ${p.sheet.monthLabel}`, M, W, { size: 12, bold: true, align: "center" }); y += 22;
    rule(0.6, "#a1a1aa"); y += 4;
    const half = W / 2;
    const item = (l: string, v: string, x: number, width: number) => { put(l, x, 80, { color: "#52525b" }); put(v, x + 80, width - 80); };
    item("Employee", `${p.employee.name} (${p.employee.code})`, M, half - 8); item("Salary sheet", p.sheet.sheetNo, M + half + 8, half - 8); y += 16;
    item("Designation", p.employee.designation ?? "—", M, half - 8); item("Period", `${formatDate(p.sheet.month)} to ${formatDate(p.sheet.periodEnd)}`, M + half + 8, half - 8); y += 16;
    item("Department", p.employee.department ?? "—", M, half - 8); y += 28;

    put("Earnings and deductions", M, W - 130, { bold: true }); put("Amount (৳)", M + W - 120, 120, { bold: true, align: "right" }); y += 16; rule(0.8, "#71717a");
    const part = (type: string, sign: string) => {
      for (const c of p.components.filter((x) => x.type === type)) line(`${c.name}${c.recurring ? "" : " (one-time)"}${c.adjusts ? ` — corrects ${c.adjusts}` : ""}`, `${sign}${n(c.amount)}`, { indent: 14, color: "#3f3f46" });
    };
    line("Gross salary", n(p.gross));
    part("ALLOWANCE", ""); line("Total allowances", n(p.allowances));
    part("DEDUCTION", "−"); line("Total deductions", `−${n(p.deductions)}`);
    line("Net salary", n(p.net), { bold: true }); y += 14;

    const cols = [M, M + W * 0.42, M + W * 0.57, M + W - 110] as const;
    room(50);
    put("Payment", cols[0], 100, { bold: true }); put("Date", cols[1], 70, { bold: true }); put("Account", cols[2], 100, { bold: true }); put("Amount (৳)", cols[3], 110, { bold: true, align: "right" }); y += 16; rule(0.8, "#71717a");
    if (!p.payments.length) { put("No payment yet.", M, W, { color: "#52525b" }); y += 19; }
    for (const x of p.payments) {
      room(34);
      put(`${x.paymentNo}${x.reference ? ` · ${x.reference}` : ""}`, cols[0], cols[1] - cols[0] - 8); put(formatDate(x.date), cols[1], cols[2] - cols[1] - 8); put(x.account, cols[2], cols[3] - cols[2] - 8);
      put(n(x.amount), cols[3], 110, { align: "right" });
      if (x.reversal) { const w = doc.widthOfString(n(x.amount)); doc.moveTo(M + W - w, y + 7).lineTo(M + W, y + 7).lineWidth(0.6).stroke("#18181b"); }
      y += 15;
      if (x.reversal) { put(`Reversed by ${x.reversal.reversalNo} on ${formatDate(x.reversal.date)}`, cols[0], W - 120, { size: 8.5, color: "#52525b" }); y += 13; }
      rule();
    }
    room(150); y += 6;
    for (const [l, v] of [["Paid", p.paid], ["Unpaid", p.unpaid]]) { put(l, M + W - 200, 80, { color: "#52525b" }); put(n(v), M + W - 120, 120, { align: "right", bold: true }); y += 16; }
    put(`Paid and unpaid as at ${formatDate(p.asOf)}.`, M, W, { size: 8.5, color: "#52525b", align: "right" }); y += 70;
    const sign = W / 2 - 24;
    for (const x of [M, M + W - sign]) doc.moveTo(x, y).lineTo(x + sign, y).lineWidth(0.6).stroke("#71717a");
    y += 5;
    put("Employee signature", M, sign, { size: 9, align: "center" }); put("Authorised signature", M + W - sign, sign, { size: 9, align: "center" });
    doc.end();
  });
}
