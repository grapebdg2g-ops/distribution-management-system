/**
 * Phase 5 Step 10c (docs/PHASE5_STEP10_PLAN.md §11): nonsense in any filter of any GET route found in the file tree is
 * refused or finds nothing; it never ends in a server error. The Super Admin asks, so no permission hides a route.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, expect, it } from "vitest";
import { GET as approvals } from "@/app/api/v1/approvals/route";
import { POST as addCustomer } from "@/app/api/v1/customers/route";
import { freshDb, superAdmin } from "../helpers";
import { call, ctx, req } from "../http";

const API = path.resolve(import.meta.dirname, "../../src/app/api/v1");
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name === "route.ts" ? [path.join(dir, e.name)] : []));
const VALUES = ["zz'%\\\"", "2026-99-99", "-1", "99999999999999999999", "\0"];
let admin: Awaited<ReturnType<typeof superAdmin>>;

beforeAll(async () => { await freshDb(); admin = await superAdmin(); });

it("no filter value makes a GET route fail", async () => {
  const failed: string[] = [];
  let asked = 0;
  for (const file of walk(API)) {
    const src = readFileSync(file, "utf8");
    if (!/export const GET\b/.test(src)) continue;
    const { GET } = (await import(file)) as { GET: Parameters<typeof call>[0] };
    const rel = path.relative(API, path.dirname(file));
    const params = Object.fromEntries([...rel.matchAll(/\[(\w+)\]/g)].map((m) => [m[1], m[1] === "report" ? "trial-balance" : "none"]));
    const keys = new Set([...[...src.matchAll(/(\w+): z\./g)].map((m) => m[1]), "page", "search", "sort", "from", "to", "status"]);
    for (const key of keys) for (const value of VALUES) {
      const res = await GET(req(`/api/v1/${rel}?${key}=${encodeURIComponent(value)}`, { token: admin.token }), ctx(params));
      asked += 1;
      if (res.status >= 500) failed.push(`${rel} ${key}=${JSON.stringify(value)}`);
    }
  }
  expect(failed).toEqual([]);
  expect(asked).toBeGreaterThan(2000);
}, 300_000);

it("a route without a dynamic part answers when Next.js passes no params", async () => {
  const res = await approvals(req("/api/v1/approvals", { token: admin.token }), { params: Promise.resolve(undefined) } as never);
  expect(res.status).toBe(200);
});

it("an unknown status and a NUL character are bad input; ordinary text is not", async () => {
  const bad = await call(approvals, "/api/v1/approvals?status=NOPE", admin);
  expect([bad.status, bad.json.error?.message]).toEqual([422, "Check the filter values"]);
  const body = (name: string) => call(addCustomer, "/api/v1/customers", admin, { method: "POST", body: { name, type: "RETAIL", defaultTier: "RETAIL", mobile: "01712345678", creditLimit: "0" } });
  expect((await body("Rahman\0Store")).status).toBe(422);
  expect((await body("Rahman \\u0000 Store")).status).toBe(200); // the six typed characters, not the NUL character
});
