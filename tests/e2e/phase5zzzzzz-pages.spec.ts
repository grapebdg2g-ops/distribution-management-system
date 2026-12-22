import { test, expect } from "@playwright/test";
import { readdirSync } from "node:fs";
import path from "node:path";
import { signIn } from "./session";

/**
 * Phase 5 Step 10c (docs/PHASE5_STEP10_PLAN.md §11): every page found in the file tree, so a page added later is walked
 * too. Without a session it leads to the sign-in page; Data Entry and an SR open only the pages listed here.
 */
const APP = path.resolve(__dirname, "../../src/app");
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name === "page.tsx" ? [dir] : []));
const PAGES = [...new Set(walk(APP).map((d) => "/" + path.relative(APP, d).split(path.sep).filter((s) => !/^\(.*\)$/.test(s)).join("/")))].filter((p) => p !== "/login").sort();
const url = (p: string) => p.replace("[report]", "sales-summary").replace(/\[[^\]]+\]/g, "none");

test("every page without a session leads to the sign-in page", async ({ playwright, baseURL }) => {
  expect(PAGES.length).toBeGreaterThan(90);
  const api = await playwright.request.newContext({ baseURL });
  const open: string[] = [];
  for (const p of PAGES) {
    const r = await api.get(url(p), { maxRedirects: 0 });
    const html = await r.text();
    if (!/\/login/.test(r.headers().location ?? "") && !/url=\/login|NEXT_REDIRECT;\w+;\/login/.test(html)) open.push(`${p} ${r.status()}`);
  }
  await api.dispose();
  expect(open).toEqual([]);
});

const OPEN: Record<string, { password: string; pages: string[] }> = {
  // Data Entry Operator: drafts and master data; no accounting, SR / DSR, staff, message, report, approval or settings page.
  rina: { password: "RinaPass2026", pages: [
      "/", "/change-password", "/customers", "/customers/[id]", "/customers/dues", "/orders", "/orders/[id]", "/orders/[id]/edit", "/orders/new",
      "/orders/pending", "/products", "/products/brands", "/products/categories", "/products/import", "/products/import/[id]", "/products/units",
      "/profile", "/purchases", "/purchases/[id]", "/purchases/[id]/edit", "/purchases/new", "/purchases/payments", "/purchases/returns",
      "/purchases/returns/[id]", "/purchases/returns/new", "/sales", "/sales/[id]", "/sales/[id]/edit", "/sales/[id]/receipt", "/sales/collections",
      "/sales/collections/[id]", "/sales/new", "/sales/registers", "/sales/returns", "/sales/returns/[id]", "/sales/returns/new", "/stock",
      "/stock/adjustments", "/stock/adjustments/[id]", "/stock/adjustments/[id]/edit", "/stock/adjustments/new", "/stock/counts",
      "/stock/counts/[id]", "/stock/counts/new", "/stock/movements", "/stock/products/[id]", "/stock/warehouse", "/suppliers", "/suppliers/[id]",
    ] },
  // SR self-service (P5-Q5): own customers, orders, invoices and SR pages, and the product list; nothing else of the office.
  nasir: { password: "NasirPass2026", pages: [
      "/", "/change-password", "/customers", "/customers/[id]", "/customers/dues", "/orders", "/orders/[id]", "/orders/[id]/edit", "/orders/new",
      "/products", "/products/brands", "/products/categories", "/products/units", "/profile", "/sales", "/sales/[id]", "/sales/[id]/receipt",
      "/sales/collections", "/sales/collections/[id]", "/sr", "/sr/[id]", "/sr/commission", "/sr/commission/[id]", "/sr/commission/payments",
      "/sr/deposits", "/sr/deposits/[id]", "/sr/field-collections", "/sr/field-collections/[id]", "/sr/field-collections/new", "/sr/offsets",
      "/sr/targets", "/sr/targets/detail", "/sr/write-offs",
    ] },
};
for (const [username, { password, pages }] of Object.entries(OPEN)) {
  test(`${username} opens only the pages of the role`, async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page, { username, password });
    const open: string[] = [];
    for (const p of PAGES) {
      const r = await page.request.get(url(p));
      expect(r.status(), p).toBeLessThan(500);
      if (!(await r.text()).includes("Access denied")) open.push(p);
    }
    expect(open).toEqual(pages);
  });
}
