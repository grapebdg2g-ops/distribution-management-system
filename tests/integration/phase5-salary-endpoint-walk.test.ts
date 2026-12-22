/**
 * Phase 5 Step 6f (docs/PHASE5_STEP6F_PLAN.md §4; parent plan §13.2): the endpoint walk. Every `GET` route under
 * src/app/api/v1 — found by scanning the file tree, so a route added later is walked too — is called as Manager, as
 * Sales Manager and as a custom role with accounting:VIEW + reports + audit (none of them holds salary:VIEW), on the
 * Step 6e salary fixture. Each answer is either a refusal or free of salary identity and document data (S11, P6,
 * S13). Dynamic segments are filled with the fixture's salary ids and report keys; the other records' ids give 404.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import path from "node:path";
import type { NextRequest } from "next/server";
import readXlsxFile from "read-excel-file/node";
import { prisma } from "@/server/db";
import { REPORT_KEYS } from "@/server/modules/reports/service";
import { ctx, req } from "../http";
import { downloadedPdfTexts } from "../pdf-text";
import { LEGACY_AMOUNT, LEGACY_NID, salaryFixture, type Who } from "../salary-6e-fixture";

type Route = (r: NextRequest, c: ReturnType<typeof ctx>) => Promise<Response>;
const API = path.resolve(import.meta.dirname, "../../src/app/api/v1");
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name === "route.ts" ? [path.join(dir, e.name)] : []));

let F: Awaited<ReturnType<typeof salaryFixture>>;
/** Salary document data: never shown to a user without salary:VIEW. */
let documents: string[] = [];
/** Employee identity: profile data under `staff` (allowed on the staff and audit endpoints), never next to salary data elsewhere. */
let identity: string[] = [];
const PROFILE_ROUTES = /^(employees|audit-logs)(\/|$)/;

beforeAll(async () => {
  F = await salaryFixture();
  const sheets = await prisma.salarySheet.findMany({ select: { id: true, sheetNo: true, journalEntryId: true } });
  const lines = await prisma.salarySheetLine.findMany({ select: { id: true } });
  const payments = await prisma.salaryPayment.findMany({ select: { id: true, paymentNo: true, journalEntryId: true } });
  const revs = await prisma.salaryPaymentReversal.findMany({ select: { id: true, reversalNo: true, journalEntryId: true } });
  const sheetRevs = await prisma.salarySheetReversal.findMany({ select: { id: true, reversalNo: true, journalEntryId: true } });
  const structures = await prisma.employeeSalaryStructure.findMany({ select: { id: true } });
  const journalIds = [...sheets, ...payments, ...revs, ...sheetRevs].map((x) => x.journalEntryId).filter((x): x is string => !!x);
  const journals = await prisma.journalEntry.findMany({ where: { id: { in: journalIds } }, select: { id: true, entryNo: true } });
  documents = [
    "CHQ-6E-SECRET-REF", LEGACY_NID, LEGACY_AMOUNT,
    ...sheets.flatMap((s) => [s.id, s.sheetNo]), ...lines.map((l) => l.id), ...payments.flatMap((p) => [p.id, p.paymentNo]),
    ...revs.flatMap((r) => [r.id, r.reversalNo]), ...sheetRevs.flatMap((r) => [r.id, r.reversalNo]), ...structures.map((s) => s.id),
    ...journals.flatMap((j) => [j.id, j.entryNo]),
  ];
  identity = ["Test Employee", "S6E-A", "S6E-B", F.E.a, F.E.b];
});

/** Values for each dynamic segment: the fixture's salary ids (the probe) and, for keyed routes, every key. */
function candidates(segment: string, rel: string): string[] {
  const salaryIds = [F.sheets.oct.id, F.sheets.sep.id, F.L.octA, F.P.octA.id, F.P.octB2.id, F.E.a, F.sheets.oct.journalEntryId!];
  if (segment === "report" && rel.startsWith("accounting/")) return ["trial-balance", "general-ledger", "profit-loss", "balance-sheet", "cash-flow", "cashbook", "cash-position", "supplier-statement", "voucher-register", "expense-register", "income-register"];
  if (segment === "report" && rel.startsWith("salary/")) return ["payable", "payments", "employee-history", "components", "payroll-6100"];
  if (segment === "report" && rel.startsWith("reports/")) return REPORT_KEYS;
  if (segment === "type") return ["products", "customers", "suppliers"];
  if (segment === "name") return ["probe.sql"];
  return salaryIds;
}

/** Step 8d: the same questions as Excel and PDF files, for the routes that make them. */
const FILES = /^(accounting\/reports|reports|salary\/reports|salary\/payslips|sales\/registers\/export)/;
const queries = (rel: string) => (FILES.test(rel) ? [...new Set(jsonQueries(rel).map((q) => q.replace(/&?format=csv/, "")))].flatMap((q) => ["", "xlsx", "pdf"].map((f) => (f ? `${q}${q ? "&" : ""}format=${f}` : q))).concat(jsonQueries(rel)) : jsonQueries(rel));

/** What a reader of the file sees. */
async function fileText(res: Response): Promise<string> {
  const body = Buffer.from(await res.arrayBuffer());
  const type = res.headers.get("content-type") ?? "";
  if (type.includes("spreadsheetml")) return (await readXlsxFile(body)).map((sheet) => JSON.stringify(sheet.data)).join("\n");
  if (type.includes("pdf")) return downloadedPdfTexts(body).join("\n");
  return body.toString("utf8");
}

function jsonQueries(rel: string): string[] {
  const base = ["", "pageSize=200", "format=csv", "from=2026-07-01&to=2026-12-31", "asOf=2026-12-31"];
  if (rel.startsWith("accounting/reports")) {
    return [`from=2026-07-01&to=2026-12-31&asOf=2026-12-31&accountId=${F.acc.salaries}`, `from=2026-07-01&to=2026-12-31&accountId=${F.acc.payable}`,
      `from=2026-07-01&to=2026-12-31&accountId=${F.cash.coaId}&format=csv`, `from=2026-07-01&to=2026-12-31&moneyAccountId=${F.cash.id}`,
      `from=2026-07-01&to=2026-12-31&moneyAccountId=${F.cash.id}&format=csv`, "from=2026-07-01&to=2026-12-31&asOf=2026-12-31&format=csv"];
  }
  if (rel.startsWith("audit-logs")) return [...base, "entity=SalarySheet&pageSize=200", "entity=SalaryPayment&pageSize=200", "entity=JournalEntry&pageSize=200"];
  if (rel.startsWith("salary/") || rel.startsWith("salary-")) return ["", `employeeId=${F.E.a}`, "format=csv"];
  if (rel.startsWith("employees")) return [...base, `employeeId=${F.E.a}`];
  return base;
}

describe("endpoint walk (parent §13.2): no salary data for users without salary:VIEW", () => {
  it("every GET route as Manager, Sales Manager and an accounting custom role", async () => {
    // The readers do find names in a file: the salary user's own Excel and PDF hold them.
    const salaryReport = (await import("@/app/api/v1/salary/reports/[report]/route")).GET as Route;
    for (const f of ["xlsx", "pdf"]) expect(await fileText(await salaryReport(req(`/api/v1/salary/reports/payments?from=2026-10-01&to=2026-12-15&format=${f}`, F.admin), ctx({ report: "payments" }))), f).toContain("Test Employee");
    const files = walk(API);
    const routes: { rel: string; GET: Route }[] = [];
    for (const f of files) {
      const mod = (await import(f)) as { GET?: Route };
      if (mod.GET) routes.push({ rel: path.relative(API, path.dirname(f)).split(path.sep).join("/"), GET: mod.GET });
    }
    expect(routes.length).toBeGreaterThanOrEqual(126);
    const answered: Record<string, Set<string>> = {};
    const leaks: string[] = [];
    let calls = 0;
    let files200 = 0;
    for (const who of [F.manager, F.salesManager, F.ledger] as Who[]) {
      const label = who === F.manager ? "Manager" : who === F.salesManager ? "Sales Manager" : "accounting role";
      answered[label] = new Set();
      for (const { rel, GET } of routes) {
        const segs = [...rel.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]);
        // Cartesian product of the dynamic segments (no route has more than two).
        let fills: Record<string, string>[] = [{}];
        for (const s of segs) fills = fills.flatMap((f) => candidates(s, rel).map((v) => ({ ...f, [s]: v })));
        for (const params of fills) {
          const p = rel.replace(/\[([^\]]+)\]/g, (_, s: string) => params[s]);
          for (const q of queries(rel)) {
            const url = `/api/v1/${p}${q ? `?${q}` : ""}`;
            const res = await GET(req(url, { token: who.token, csrf: who.csrf }), ctx(params));
            const r = { status: res.status, text: await fileText(res) };
            if (r.status === 200 && /format=(xlsx|pdf)/.test(q)) files200 += 1;
            calls += 1;
            if ([401, 403, 404, 405, 409, 422].includes(r.status)) continue;
            if (r.status === 200) answered[label].add(rel);
            const body = r.text;
            for (const s of documents) if (body.includes(s)) leaks.push(`${label} ${r.status} ${url}: document ${s}`);
            if (!PROFILE_ROUTES.test(rel)) for (const s of identity) if (body.includes(s)) leaks.push(`${label} ${r.status} ${url}: identity ${s}`);
            expect(r.status, `${label} ${url}: ${body.slice(0, 200)}`).toBeLessThan(500);
          }
        }
      }
    }
    expect(leaks).toEqual([]);
    expect(files200).toBeGreaterThan(200);
    // The walk is not trivially all refusals: the masked ledgers and statements answered.
    expect(answered.Manager.has("accounting/reports/[report]")).toBe(true);
    expect(answered["accounting role"].has("accounting/reports/[report]")).toBe(true);
    expect(answered["Sales Manager"].has("accounting/reports/[report]")).toBe(true);
    expect(answered.Manager.has("reports/[report]")).toBe(true);
    console.info(`endpoint walk: ${routes.length} GET routes, ${calls} calls, ${files200} Excel / PDF files read; answered 200 — ${Object.entries(answered).map(([k, v]) => `${k}: ${v.size}`).join(", ")}`);
  }, 600_000);
});
