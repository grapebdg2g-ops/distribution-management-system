/**
 * Phase 5 Step 8d (docs/PHASE5_STEP8_PLAN.md §14): every API route found in the file tree, so a route added later is walked too.
 * 1. Without a session every route refuses (except sign-in and the health check).
 * 2. An account without any permission gets only its own account data and what every signed-in user may read.
 * 3. An SR self-service account (P5-Q5) gets only the routes that opted in; no report and no export file.
 */
import { beforeAll, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import path from "node:path";
import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { createSession } from "@/server/auth/session";
import { createRep } from "@/server/modules/sr/service";
import { REPORT_KEYS } from "@/server/modules/reports/service";
import { REPORTS } from "@/server/modules/accounting/reports";
import { ctx, req } from "../http";
import { freshDb, meta, superAdmin, userWithCustomRole, userWithRole } from "../helpers";

type Route = (r: NextRequest, c: ReturnType<typeof ctx>) => Promise<Response>;
const API = path.resolve(import.meta.dirname, "../../src/app/api/v1");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name === "route.ts" ? [path.join(dir, e.name)] : []));
const routes: { rel: string; method: (typeof METHODS)[number]; run: Route }[] = [];

beforeAll(async () => {
  await freshDb();
  for (const f of walk(API)) {
    const mod = (await import(f)) as Partial<Record<(typeof METHODS)[number], Route>>;
    for (const method of METHODS) if (mod[method]) routes.push({ rel: path.relative(API, path.dirname(f)).split(path.sep).join("/"), method, run: mod[method] });
  }
});

/** Each dynamic segment filled with a value that reaches the permission check; keyed routes with every key. */
function targets(rel: string): { url: string; params: Record<string, string> }[] {
  const values = (s: string) => (s === "report" ? (rel.startsWith("reports/") ? [...REPORT_KEYS] : rel.startsWith("accounting/") ? Object.keys(REPORTS) : ["payable", "payments", "employee-history", "components", "payroll-6100"]) : s === "type" ? ["products", "customers"] : ["none"]);
  let fills: Record<string, string>[] = [{}];
  for (const [, s] of rel.matchAll(/\[([^\]]+)\]/g)) fills = fills.flatMap((f) => values(s).map((v) => ({ ...f, [s]: v })));
  return fills.map((params) => ({ url: `/api/v1/${rel.replace(/\[([^\]]+)\]/g, (_, s: string) => params[s])}`, params }));
}

/** Routes (GET, with every file format) that answered this user with something. */
async function answered(who: { token: string; csrf: string }) {
  const out = new Set<string>();
  for (const r of routes.filter((x) => x.method === "GET")) for (const { url, params } of targets(r.rel)) for (const q of ["", "?format=csv", "?format=xlsx", "?format=pdf"]) {
    const res = await r.run(req(url + q, who), ctx(params));
    expect(res.status, url + q).toBeLessThan(500);
    if (![401, 403].includes(res.status)) out.add(r.rel);
  }
  return [...out].sort();
}

it("without a session every route and method refuses", async () => {
  expect(routes.length).toBeGreaterThan(200);
  const open: string[] = [];
  for (const r of routes) for (const { url, params } of targets(r.rel)) {
    const res = await r.run(req(url, { method: r.method, body: r.method === "GET" ? undefined : {} }), ctx(params));
    if (res.status !== 401) open.push(`${r.method} ${r.rel} ${res.status}`);
  }
  expect(open).toMatchInlineSnapshot(`
    [
      "POST auth/login 422",
      "GET health 200",
    ]
  `);
}, 120_000);

it("without any permission: no business data", async () => {
  const nobody = await userWithCustomRole("NO_RIGHTS", []);
  expect(await answered(nobody)).toMatchInlineSnapshot(`
    [
      "auth/me",
      "health",
      "notifications",
      "settings/company/logo",
    ]
  `);
}, 120_000);

it("SR self-service: only the routes that opted in; no report, no file", async () => {
  const admin = (await superAdmin()).auth;
  const { user } = await userWithRole("SALES_REPRESENTATIVE");
  const rep = await createRep(admin, { name: "Nasir", type: "SR", mobile: "01911000009" }, meta);
  const { employeeId } = await prisma.salesRepresentative.findUniqueOrThrow({ where: { id: rep.id }, select: { employeeId: true } });
  await prisma.user.update({ where: { id: user.id }, data: { employeeId } });
  const s = await createSession(prisma, user.id, { ip: "127.0.0.1" });
  const list = await answered({ token: s.token, csrf: s.csrfToken });
  expect(list.filter((r) => /report|export|salary|audit|approvals|accounting|supplier|purchase|user|employee|backup/.test(r))).toEqual([]);
  expect(list).toMatchInlineSnapshot(`
    [
      "areas/options",
      "auth/me",
      "brands",
      "categories",
      "collections",
      "collections/[id]",
      "commission-offsets",
      "commission-payments",
      "commission-statements",
      "commission-statements/[id]",
      "customers",
      "customers/[id]",
      "customers/[id]/assignment",
      "customers/[id]/collection-state",
      "customers/[id]/ledger",
      "customers/[id]/prices",
      "customers/options",
      "dashboard",
      "field-collections",
      "field-collections/[id]",
      "health",
      "notifications",
      "orders",
      "orders/[id]",
      "products",
      "products/[id]",
      "products/options",
      "sales",
      "sales/[id]",
      "sales/products",
      "sr",
      "sr-deposits",
      "sr-deposits/[id]",
      "sr-write-offs",
      "sr/[id]",
      "sr/[id]/customers",
      "sr/[id]/statement",
      "sr/options",
      "targets",
      "targets/[id]",
      "targets/detail",
      "units",
    ]
  `);
}, 120_000);

/** Changing routes (POST, PUT, PATCH, DELETE) that did not refuse this caller. */
async function changed(who: { token: string; csrf?: string }) {
  const out = new Set<string>();
  for (const r of routes.filter((x) => x.method !== "GET" && !x.rel.startsWith("auth/"))) for (const { url, params } of targets(r.rel)) {
    const res = await r.run(req(url, { ...who, method: r.method, body: {} }), ctx(params));
    expect(res.status, `${r.method} ${url}`).toBeLessThan(500);
    if (res.status !== 403) out.add(`${r.method} ${r.rel}`);
  }
  return [...out].sort();
}

it("Step 10c: every changing route refuses a request without the CSRF token, even from the Super Admin", async () => {
  const { token } = await superAdmin();
  expect(await changed({ token })).toEqual([]);
}, 120_000);

it("Step 10c: every changing route refuses an account without permission; SR self-service reaches only its own entries", async () => {
  expect(await changed(await userWithCustomRole("NO_RIGHTS_WRITE", []))).toMatchInlineSnapshot(`
    [
      "POST notifications/[id]/read",
      "POST notifications/read-all",
    ]
  `);
  const { user } = await userWithRole("SALES_REPRESENTATIVE");
  const rep = await createRep((await superAdmin()).auth, { name: "Kamal", type: "SR", mobile: "01911000010" }, meta);
  const { employeeId } = await prisma.salesRepresentative.findUniqueOrThrow({ where: { id: rep.id }, select: { employeeId: true } });
  await prisma.user.update({ where: { id: user.id }, data: { employeeId } });
  const s = await createSession(prisma, user.id, { ip: "127.0.0.1" });
  expect(await changed({ token: s.token, csrf: s.csrfToken })).toMatchInlineSnapshot(`
    [
      "PATCH orders/[id]",
      "POST customers",
      "POST field-collections",
      "POST field-collections/[id]/cancel",
      "POST notifications/[id]/read",
      "POST notifications/read-all",
      "POST orders",
    ]
  `);
}, 120_000);
