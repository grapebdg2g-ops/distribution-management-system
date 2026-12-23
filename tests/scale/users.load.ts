/**
 * Phase 6 Step 5 (docs/PHASE6_PLAN.md §7, OD-47 (a)): 20 users at once, over HTTP, against the production build and the two-year
 * database of `npm run test:scale`, with large logs. 95 % of postings within 1 s, screens within 2 s, no failed request, and every
 * ledger check passes afterwards. Two rounds: a busy day (a pause of 1 – 3 s after every click) and, for the correctness under the
 * heaviest use, everybody clicking without any pause. The speed targets hold for the first; the second is only reported.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db";
import { todayISO } from "@/lib/dates";
import { createSession } from "@/server/auth/session";
import { REPORT_KEYS } from "@/server/modules/reports/service";
import { runChecks } from "../../scripts/verify-ledgers";
import { superAdmin, userWithRole } from "../helpers";
import { fillLogs } from "./logs";

const PORT = 3200, BASE = `http://localhost:${PORT}`;
const POSTING_MS = 1_000, SCREEN_MS = 2_000;
const SECONDS = Number(process.env.LOAD_SECONDS ?? 120), RUSH_SECONDS = Number(process.env.LOAD_RUSH_SECONDS ?? 30);

type Kind = "posting" | "draft" | "screen";
type Who = { token: string; csrf: string; name: string };
type Sample = { kind: Kind; what: string; ms: number };
let server: ChildProcess;
let samples: Sample[] = [];
let failures: string[] = [];
let pause = async () => {};
const today = todayISO();
const rnd = (n: number) => Math.floor(Math.random() * n);
const pick = <T,>(xs: T[]) => xs[rnd(xs.length)];

async function send(who: Who, kind: Kind, what: string, path: string, body?: unknown) {
  const start = performance.now();
  let status = 0, text = "";
  try {
    const r = await fetch(BASE + path, {
      method: body === undefined ? "GET" : "POST", redirect: "manual", body: body === undefined ? undefined : JSON.stringify(body),
      headers: { cookie: `dms_session=${who.token}`, ...(body === undefined ? {} : { "content-type": "application/json", "x-csrf-token": who.csrf, "idempotency-key": randomUUID() }) },
    });
    status = r.status;
    text = await r.text();
  } catch (e) { text = String(e); }
  samples.push({ kind, what, ms: performance.now() - start });
  // A page that fails while it is being sent still has status 200: Next.js then puts the error's digest into it.
  if (status !== 200 || (body === undefined && /Access denied|data-dgst=|NEXT_HTTP_ERROR/.test(text))) failures.push(`${who.name} ${what} ${path}: ${status} ${text.slice(0, 250)}`);
  await pause();
  return body === undefined || status !== 200 ? null : (JSON.parse(text).data as { id: string });
}
const see = (who: Who, path: string, what = path.split("?")[0]) => send(who, "screen", what, path);
const post = (who: Who, what: string, path: string, body: unknown) => send(who, "posting", what, path, body);
const draft = (who: Who, what: string, path: string, body: unknown) => send(who, "draft", what, path, body);

let products: string[], customers: string[], suppliers: string[], banks: string[], expenseCat: string, repCustomers: Record<string, string[]>;

async function invoice(w: Who) {
  await see(w, "/sales");
  await see(w, "/sales/new");
  const items = Array.from({ length: 3 }, () => pick(products)).filter((x, i, a) => a.indexOf(x) === i).map((productId) => ({ productId, qty: String(1 + rnd(3)) }));
  const s = await draft(w, "invoice, draft", "/api/v1/sales", { date: today, customerId: pick(customers), channel: "WHOLESALE", items });
  if (!s) return;
  await post(w, "invoice", `/api/v1/sales/${s.id}/post`, rnd(3) ? {} : { paidAmount: "50", moneyAccountId: pick(banks) });
  await see(w, `/sales/${s.id}`, "/sales/[id]");
  await see(w, `/sales/${s.id}/receipt`, "/sales/[id]/receipt");
}
async function cash(w: Who) {
  await see(w, "/sales/collections");
  await see(w, "/sales/collections/new");
  const customerId = pick(customers);
  const c = await post(w, "collection", "/api/v1/collections", { date: today, customerId, moneyAccountId: pick(banks), amount: String(100 + rnd(900)), confirmDuplicate: true });
  if (c) await see(w, `/sales/collections/${c.id}`, "/sales/collections/[id]");
  await see(w, `/customers/${customerId}`, "/customers/[id]");
  await see(w, "/accounting/expenses");
  await post(w, "expense", "/api/v1/expenses", { date: today, categoryId: expenseCat, moneyAccountId: pick(banks), amount: String(10 + rnd(90)), description: "Load test" });
}
async function goods(w: Who) {
  await see(w, "/purchases");
  await see(w, "/purchases/new");
  const first = rnd(products.length - 5), supplierId = pick(suppliers);
  const p = await draft(w, "purchase, draft", "/api/v1/purchases", { date: today, supplierId, items: products.slice(first, first + 5).map((productId) => ({ productId, qty: "20", rate: "60" })) });
  if (!p) return;
  await post(w, "purchase", `/api/v1/purchases/${p.id}/post`, {});
  await see(w, `/purchases/${p.id}`, "/purchases/[id]");
  await post(w, "supplier payment", "/api/v1/supplier-payments", { supplierId, date: today, moneyAccountId: pick(banks), amount: String(100 + rnd(900)), confirmDuplicate: true });
  await see(w, "/purchases/payments");
  await see(w, "/stock");
}
async function order(w: Who, own = customers) {
  await see(w, "/orders");
  await see(w, "/orders/new");
  const o = await draft(w, "order", "/api/v1/orders", { date: today, customerId: pick(own), channel: "WHOLESALE", items: [{ productId: pick(products), qty: "2" }] });
  if (o) await see(w, `/orders/${o.id}`, "/orders/[id]");
  await see(w, "/customers");
}

/** Every page without a parameter that shows data, every report, and the logs in the ways they are searched. */
const LOGS = [
  "/settings/audit-logs", "/settings/audit-logs?dir=asc", "/settings/audit-logs?page=2000", "/settings/audit-logs?entity=Sale", "/settings/audit-logs?action=REVERSE", "/settings/audit-logs?search=superadmin",
  "/settings/audit-logs?from=2026-03-01&to=2026-03-31", "/settings/login-history", "/settings/login-history?success=false", "/settings/login-history?search=10.0.0.7",
  "/messaging", "/messaging?status=FAILED", "/messaging?channel=EMAIL", "/messaging?status=LOGGED&page=500", "/messaging?from=2026-03-01&to=2026-03-31",
];
const PAGES = [
  "/", "/products", "/products/categories", "/products/brands", "/products/units", "/suppliers", "/customers", "/customers?search=Shop", "/customers/dues", "/orders", "/orders/pending", "/sales", "/sales?search=INV", "/sales?page=200",
  "/sales/registers", "/sales/approvals", "/sales/returns", "/sales/collections", "/purchases", "/purchases/returns", "/purchases/payments", "/stock", "/stock/movements", "/stock/movements?page=500", "/stock/adjustments",
  "/stock/counts", "/stock/approvals", "/stock/warehouse", "/sr", "/sr/areas", "/sr/field-collections", "/sr/deposits", "/sr/commission", "/sr/commission/rules", "/sr/targets", "/staff", "/salary", "/users", "/users/roles",
  "/accounting", "/accounting/chart-of-accounts", "/accounting/money-accounts", "/accounting/vouchers", "/accounting/expenses", "/accounting/income", "/accounting/approvals", "/accounting/statements", "/settings", "/settings/numbering", "/settings/financial-years",
];

/** The users, each in the role that does this work. Returns what one of them does next. */
async function people(): Promise<(() => Promise<void>)[]> {
  const who = async (role: string): Promise<Who> => { const u = await userWithRole(role); return { token: u.token, csrf: u.csrf, name: role }; };
  const jobs: (() => Promise<void>)[] = [];
  for (let i = 0; i < 6; i += 1) { const w = await who(i % 2 ? "SALES_MANAGER" : "MANAGER"); jobs.push(() => invoice(w)); }
  for (let i = 0; i < 4; i += 1) { const w = await who("ACCOUNTANT"); jobs.push(() => cash(w)); }
  for (let i = 0; i < 2; i += 1) { const w = await who("MANAGER"); jobs.push(() => goods(w)); }
  for (let i = 0; i < 2; i += 1) { const w = await who("DATA_ENTRY_OPERATOR"); jobs.push(() => order(w)); }
  for (const [repId, own] of Object.entries(repCustomers).slice(0, 2)) {
    const u = await userWithRole("SALES_REPRESENTATIVE");
    const { employeeId } = await prisma.salesRepresentative.findUniqueOrThrow({ where: { id: repId }, select: { employeeId: true } });
    await prisma.user.updateMany({ where: { employeeId }, data: { employeeId: null } }); // of a run before
    await prisma.user.update({ where: { id: u.user.id }, data: { employeeId } });
    const s = await createSession(prisma, u.user.id, { ip: "127.0.0.1" }), w = { token: s.token, csrf: s.csrfToken, name: "SR" };
    jobs.push(async () => { await see(w, "/", "/ (own figures of an SR)"); await order(w, own); });
  }
  // Four look around: between them they open every page and every report again and again.
  const sa = await superAdmin(), boss = { token: sa.token, csrf: sa.csrf, name: "SUPER_ADMIN" };
  const tour = [PAGES, REPORT_KEYS.filter((k) => k !== "sr-statement").map((k) => `/reports/${k}`), LOGS, [...PAGES].reverse()];
  for (const list of tour) { let n = 0; jobs.push(async () => { const p = list[n++ % list.length]; await see(boss, p, LOGS.includes(p) ? p : undefined); }); }
  expect(jobs).toHaveLength(20);
  return jobs;
}

async function round(seconds: number, wait: () => number) {
  samples = []; failures = [];
  const jobs = await people();
  pause = () => new Promise((r) => setTimeout(r, wait()));
  const end = Date.now() + seconds * 1000;
  await Promise.all(jobs.map(async (job, i) => { await new Promise((r) => setTimeout(r, i * 100)); while (Date.now() < end) await job(); }));
}
const quantile = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil(xs.length * q) - 1)] ?? 0;
function report(title: string) {
  const line = (name: string, xs: number[]) => `${String(xs.length).padStart(6)} ×  half ${String(Math.round(quantile(xs, 0.5))).padStart(5)}  95 % ${String(Math.round(quantile(xs, 0.95))).padStart(5)}  slowest ${String(Math.round(Math.max(...xs))).padStart(5)} ms  ${name}`;
  const by = Object.entries(Object.groupBy(samples, (s) => `${s.kind}: ${s.what}`)).map(([k, v]) => [k, v!.map((s) => s.ms)] as const).sort((a, b) => Math.max(...b[1]) - Math.max(...a[1]));
  console.info(`\n${title}\n${(["posting", "draft", "screen"] as Kind[]).map((k) => line(`ALL ${k}`, samples.filter((s) => s.kind === k).map((s) => s.ms))).join("\n")}\n${by.slice(0, 45).map(([k, v]) => line(k, v)).join("\n")}`);
  if (failures.length) console.info(`FAILED ${failures.length}\n${failures.slice(0, 12).join("\n")}`);
}

beforeAll(async () => {
  expect(await prisma.sale.count(), "run `npm run test:scale` first: this test uses its database").toBeGreaterThan(10_000);
  await fillLogs();
  products = (await prisma.inventory.findMany({ where: { qtyOnHand: { gt: 150 } }, select: { productId: true }, orderBy: { productId: "asc" } })).map((x) => x.productId);
  expect(products.length).toBeGreaterThan(50);
  customers = (await prisma.customer.findMany({ where: { isWalkIn: false }, select: { id: true } })).map((x) => x.id);
  suppliers = (await prisma.supplier.findMany({ select: { id: true } })).map((x) => x.id);
  banks = (await prisma.moneyAccount.findMany({ where: { kind: "BANK" }, select: { id: true } })).map((x) => x.id);
  expenseCat = (await prisma.expenseCategory.findFirstOrThrow({ where: { name: { contains: "Rent" } } })).id;
  repCustomers = {};
  for (const a of await prisma.customerRepAssignment.findMany({ where: { endedAt: null }, select: { repId: true, customerId: true } })) (repCustomers[a.repId] ??= []).push(a.customerId);

  server = spawn("node_modules/.bin/next", ["start", "-p", String(PORT)], { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, NODE_ENV: "production", APP_URL: BASE, NEXT_TELEMETRY_DISABLED: "1", SMS_DRIVER: "log", SMTP_HOST: "" } });
  for (let i = 0; ; i += 1) {
    if (await fetch(`${BASE}/api/v1/health`).then((r) => r.ok, () => false)) break;
    if (i > 60) throw new Error("The server did not start: run `npm run build` first");
    await new Promise((r) => setTimeout(r, 500));
  }
});
afterAll(() => { server?.kill(); });

it("a busy day: 20 users, a pause of 1 – 3 s after every click", async () => {
  await round(20, () => 500); // the first minutes of a day are not measured: programs are loaded, connections opened
  await round(SECONDS, () => 1000 + rnd(2000));
  report(`Busy day, ${SECONDS} s`);
  expect(failures).toEqual([]);
  const postings = samples.filter((s) => s.kind !== "screen").map((s) => s.ms);
  expect(postings.length).toBeGreaterThan(100);
  expect(quantile(postings, 0.95), "95 % of postings").toBeLessThan(POSTING_MS);
  expect(samples.filter((s) => s.kind === "screen" && s.ms > SCREEN_MS).map((s) => `${s.what}: ${Math.round(s.ms)} ms`)).toEqual([]);
});

it("everybody at once without a pause: slower, but nothing fails", async () => {
  await round(RUSH_SECONDS, () => 0);
  report(`Rush, ${RUSH_SECONDS} s`);
  expect(failures).toEqual([]);
});

it("the books are right afterwards", async () => {
  expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
});
