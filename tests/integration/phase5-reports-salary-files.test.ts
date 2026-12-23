/** Phase 5 Step 8c: Excel and PDF of the salary reports, the payslip PDF, and masked ledgers in the new formats. Read-only after beforeAll. */
import { beforeAll, describe, expect, it } from "vitest";
import readXlsxFile from "read-excel-file/node";
import { prisma } from "@/server/db";
import { getPayslip, exportSalaryReport, type SalaryReportKey } from "@/server/modules/salary/reports";
import { payslipPdf } from "@/server/modules/salary/payslip-pdf";
import { reportPdf } from "@/server/reports/pdf";
import { displayValue } from "@/server/reports/types";
import { GET as salaryGet } from "@/app/api/v1/salary/reports/[report]/route";
import { GET as payslipGet } from "@/app/api/v1/salary/payslips/[lineId]/route";
import { GET as statementGet } from "@/app/api/v1/accounting/reports/[report]/route";
import { LEGACY_AMOUNT, LEGACY_NID, salaryFixture, type Who } from "../salary-6e-fixture";
import { meta } from "../helpers";
import { ctx, req } from "../http";
import { pdfTexts } from "../pdf-text";

let F: Awaited<ReturnType<typeof salaryFixture>>;
beforeAll(async () => { F = await salaryFixture(); }, 60_000);

const report = (who: Who, key: string, q: string) => salaryGet(req(`/api/v1/salary/reports/${key}?${q}`, { token: who.token }), ctx({ report: key }));
const slip = (who: Who, lineId: string) => payslipGet(req(`/api/v1/salary/payslips/${lineId}?format=pdf`, { token: who.token }), ctx({ lineId }));
const cells = async (r: Response) => (await readXlsxFile(Buffer.from(await r.arrayBuffer())) as unknown as { data: unknown[][] }[])[0].data.flat();
const csvMoney = (t: string) => t.split(/\r\n/).flatMap((l) => l.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)).filter((c) => /^-?\d+\.\d{2}$/.test(c)).map(Number);
const cases = (): [SalaryReportKey, string][] => [
  ["payable", "asOf=2026-11-30"], ["payments", "from=2026-09-01&to=2026-12-31"], ["employee-history", `employeeId=${F.E.a}&from=2026-09&to=2026-12`],
  ["components", "from=2026-09&to=2026-12"], ["payroll-6100", "from=2026-09&to=2026-12"],
];

describe("salary reports as Excel and PDF", () => {
  it("the figures are the CSV's, second tables included; no legacy field; one audit entry a file", async () => {
    for (const [key, q] of cases()) {
      const csv = csvMoney(await (await report(F.admin, key, `${q}&format=csv`)).text());
      if (key === "payable") expect(csv.pop()).toBe(66500); // the ledger line is a note in the other files
      const x = await cells(await report(F.admin, key, `${q}&format=xlsx`));
      expect(x.filter((c) => typeof c === "number"), key).toEqual(csv);
      expect(csv.length, key).toBeGreaterThan(3);
      const before = await prisma.auditLog.count({ where: { entity: "SalaryReport" } });
      const { table } = await exportSalaryReport(F.admin.auth, key, Object.fromEntries(new URLSearchParams(q)), "pdf", meta);
      expect(await prisma.auditLog.count({ where: { entity: "SalaryReport" } })).toBe(before + 1);
      const texts = pdfTexts(await reportPdf(table, { company: "Test", by: "Test", at: "now" }, { compress: false }));
      for (const s of [table, ...(table.more ?? [])]) for (const r of s.rows) for (const c of s.columns.filter((c) => c.type === "money")) if (r[c.key]) expect(texts, `${key} ${r[c.key]}`).toContain(displayValue(r[c.key], "money"));
      for (const secret of [LEGACY_NID, LEGACY_AMOUNT, displayValue(LEGACY_AMOUNT, "money")]) expect([...x.map(String), ...texts].some((t) => t.includes(secret)), key).toBe(false);
    }
  });
  it("files need salary:EXPORT", async () => {
    for (const f of ["xlsx", "pdf"]) {
      for (const who of [F.manager, F.dataEntry, F.srLogin, F.ledger, F.salaryViewer]) expect((await report(who, "payable", `format=${f}`)).status).toBe(403);
      expect((await report(F.salaryExporter, "payable", `format=${f}`)).status).toBe(200);
    }
  });
});

describe("payslip PDF", () => {
  it("the page's content, reversed payment included", async () => {
    const p = await getPayslip(F.L.octB);
    const texts = pdfTexts(await payslipPdf(p, { name: "Test Distribution Ltd", address: "Dhaka" }, { compress: false }));
    for (const s of ["Test Distribution Ltd", "Payslip — Oct 2026", "Test Employee S6E-B (S6E-B)", p.sheet.sheetNo, "01-10-2026 to 31-10-2026", "Net salary", "20,000.00", "5,000.00", "7,000.00", "15,000.00", "Employee signature"]) expect(texts, s).toContain(s);
    expect(texts.some((t) => t.startsWith(`Reversed by ${p.payments.find((x) => x.reversal)!.reversal!.reversalNo}`))).toBe(true);
    const a = pdfTexts(await payslipPdf(await getPayslip(F.L.octA), { name: "Test" }, { compress: false }));
    for (const s of ["House rent", "2,000.00", "Advance recovery", "−500.00", "31,500.00"]) expect(a, s).toContain(s);
    expect(a.some((t) => t.includes(LEGACY_NID))).toBe(false);
  });
  it("salary:VIEW only, posted sheets only, audited without amounts, never cached", async () => {
    for (const who of [F.manager, F.salesManager, F.dataEntry, F.srLogin, F.ledger, F.staffExporter]) expect((await slip(who, F.L.octA)).status).toBe(403);
    expect((await slip(F.admin, F.L.sepA)).status).toBe(404); // reversed sheet
    expect(await prisma.auditLog.count({ where: { entity: "SalaryReport", entityId: "payslip" } })).toBe(0);
    const r = await slip(F.salaryViewer, F.L.octA);
    expect([r.status, r.headers.get("content-type"), r.headers.get("cache-control")]).toEqual([200, "application/pdf", "no-store"]);
    expect(r.headers.get("content-disposition")).toContain("payslip-S6E-A-2026-10.pdf");
    const [log] = await prisma.auditLog.findMany({ where: { entity: "SalaryReport", entityId: "payslip" } });
    expect(log).toMatchObject({ action: "EXPORT", userId: F.salaryViewer.user.id, after: { format: "PDF", report: "payslip", rowCount: 1 } });
    expect(JSON.stringify(log.after)).not.toMatch(/31500|S6E-A/);
  });
});

describe("masking in the new formats (S11)", () => {
  it("a ledger without salary:VIEW names no employee in Excel", async () => {
    const get = async (who: Who) => (await cells(await statementGet(req(`/api/v1/accounting/reports/general-ledger?accountId=${F.acc.payable}&from=2026-09-01&to=2026-12-31&format=xlsx`, { token: who.token }), ctx({ report: "general-ledger" })))).join("|");
    const masked = await get(F.ledger);
    expect(masked).toContain("Salary — restricted");
    expect(masked).not.toMatch(/S6E-|Test Employee|CHQ-6E/);
    expect(await get(F.admin)).not.toContain("Salary — restricted");
  });
});
