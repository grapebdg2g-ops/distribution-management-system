import { readdirSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { Page } from "@playwright/test";
import { signIn } from "./session";
import { expect, takeBlocked, test } from "./test";

/**
 * Phase 6 Step 3 (docs/PHASE6_PLAN.md §5, OD-44). It runs after the other files, so every kind of document exists.
 * ./test fails any test in which the policy blocked something; the last tests show that the policy does block.
 */
const ADMIN = { username: "superadmin", password: "Admin@67890xyz" };
const APP = path.resolve(__dirname, "../../src/app");
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name === "page.tsx" ? [dir] : []));
const PATTERNS = [...new Set(walk(APP).map((d) => "/" + path.relative(APP, d).split(path.sep).filter((s) => !/^\(.*\)$/.test(s)).join("/")))].sort();
/** The page file a path belongs to: the one with the fewest [parameters]. */
const patternOf = (p: string) => PATTERNS.filter((x) => new RegExp(`^${x.replace(/\[[^\]]+\]/g, "[^/]+")}$`).test(p)).sort((a, b) => a.split("[").length - b.split("[").length)[0];
const policyOf = async (page: Page, url: string) => (await page.request.get(url, { maxRedirects: 0 })).headers()["content-security-policy"] ?? "";

/** Pages that open only for a draft or a posted document. The drafts are made through the application's API. */
async function documentPages(page: Page): Promise<string[]> {
  const get = async <T,>(url: string) => { // a list comes whole, or in pages as { rows }
    const { data } = (await (await page.request.get(url)).json()) as { data: T[] | { rows: T[] } };
    return Array.isArray(data) ? data : data.rows;
  };
  const post = async (url: string, body: unknown) => {
    const r = await page.evaluate(async ([u, b]) => {
      const csrf = decodeURIComponent(document.cookie.match(/(?:^|;\s*)dms_csrf=([^;]+)/)?.[1] ?? "");
      const x = await fetch(u as string, { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": csrf, "idempotency-key": crypto.randomUUID() }, body: JSON.stringify(b) });
      return { status: x.status, json: await x.json() };
    }, [url, body] as const);
    expect(r.status, `${url} ${JSON.stringify(r.json)}`).toBeLessThan(300);
    return r.json.data.id as string;
  };
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());
  type Row = { id: string };
  const [[product], [customer], [supplier], [year], accounts] = await Promise.all([get<Row>("/api/v1/products"), get<Row>("/api/v1/customers"), get<Row>("/api/v1/suppliers"),
    get<Row>("/api/v1/financial-years"), get<(Row & { type: string; isGroup: boolean; systemKey: string | null })>("/api/v1/accounts")]);
  const [[sale], [purchase]] = [await get<Row>("/api/v1/sales?status=POSTED"), await get<Row>("/api/v1/purchases?status=POSTED")];
  const [a, b] = accounts.filter((x) => x.type === "EXPENSE" && !x.isGroup && !x.systemKey);
  const items = [{ productId: product.id, qty: "1", rate: "100" }];
  return [
    `/orders/${await post("/api/v1/orders", { date, customerId: customer.id, channel: "RETAIL", items })}/edit`,
    `/sales/${await post("/api/v1/sales", { date, customerId: customer.id, channel: "RETAIL", items })}/edit`,
    `/purchases/${await post("/api/v1/purchases", { date, supplierId: supplier.id, items })}/edit`,
    `/stock/adjustments/${await post("/api/v1/stock-adjustments", { date, reason: "DAMAGE", items: [{ productId: product.id, qty: "-1" }] })}/edit`,
    `/accounting/vouchers/${await post("/api/v1/vouchers", { type: "JOURNAL", date, narration: "Draft for the page walk", lines: [{ accountId: a.id, debit: "1" }, { accountId: b.id, credit: "1" }] })}/edit`,
    `/settings/financial-years/${year.id}/close`,
    `/sales/${sale.id}/receipt`,
    `/sales/returns/new?saleId=${sale.id}`,
    `/purchases/returns/new?purchaseId=${purchase.id}`,
  ];
}

test("every page, with a real record where it shows one, opens with nothing blocked", async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, ADMIN);
  // Start at the pages without a parameter, then follow the links they show to one record of every kind.
  const queue = PATTERNS.filter((p) => !p.includes("[") && p !== "/login");
  queue.push(...(await documentPages(page)));
  const seen = new Set<string>();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`${page.url()}: ${e.message}`));
  for (let url = queue.shift(); url; url = queue.shift()) {
    const pattern = patternOf(url.split("?")[0]);
    // Reports and statements are one page file with many contents: open each of them.
    const key = pattern?.includes("[report]") ? url.split("?")[0] : pattern;
    if (!key || seen.has(key)) continue;
    const r = await page.goto(url);
    // It needs a record or a parameter (404, or it leads elsewhere): a link to it must be found, or it is in `missing`.
    if (r!.status() === 404 || patternOf(new URL(page.url()).pathname) !== pattern) continue;
    if (r!.status() >= 400) { problems.push(`${url}: ${r!.status()}`); continue; }
    seen.add(key);
    expect(r!.headers()["content-security-policy"], url).toContain("'strict-dynamic'");
    const links = await page.locator("a[href^='/']").evaluateAll((as) => as.map((a) => a.getAttribute("href")!));
    queue.push(...links.filter((l) => !l.startsWith("/api/")));
  }
  expect(problems).toEqual([]);
  const missing = PATTERNS.filter((p) => p !== "/login" && !(p.includes("[report]") ? [...seen].some((s) => patternOf(s) === p) : seen.has(p)));
  expect(missing).toEqual([]);
});

test("the chart, the progress bar and the indents are drawn: style attributes work (OD-44)", async ({ page }) => {
  await signIn(page, ADMIN);
  await page.goto("/");
  await expect(page.locator(".recharts-surface").first()).toBeVisible();
  const bar = page.getByRole("progressbar", { name: "Sales against the same days last month" });
  const [now, share] = await bar.evaluate((e) => [Number(e.getAttribute("aria-valuenow")), e.firstElementChild!.getBoundingClientRect().width / e.getBoundingClientRect().width * 100]);
  expect(Math.abs(share - now)).toBeLessThan(1);
  await page.goto("/accounting/chart-of-accounts");
  const indents = await page.locator("span[style*='padding-left']").evaluateAll((es) => es.map((e) => parseFloat(getComputedStyle(e).paddingLeft)));
  expect(Math.max(...indents)).toBeGreaterThanOrEqual(20);
});

test("print pages opened from a link keep their paper, forwards and backwards", async ({ page }) => {
  await signIn(page, ADMIN);
  const paper = async () => /MediaBox\s*\[([^\]]+)\]/.exec((await page.pdf({ preferCSSPageSize: true })).toString("latin1"))![1].trim().split(/\s+/).slice(2).map((n) => Math.round(Number(n)));
  await page.goto("/salary");
  const sheet = await page.locator("a[href^='/salary/']").evaluateAll((as) => as.map((a) => a.getAttribute("href")!).find((h) => /^\/salary\/c[a-z0-9]{20,}$/.test(h)));
  await page.goto(sheet!);
  await page.locator(`a[href='${sheet}/print']`).click();
  await expect(page.getByTestId("salary-sheet-print")).toBeVisible();
  expect(await paper()).toEqual([842, 595]); // A4 landscape
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page).toHaveURL(new RegExp(`${sheet}$`));
  expect(await paper()).toEqual([612, 792]); // the browser's own default: nothing is left of the print page's paper
});

test("headers: a new nonce every time, HTTPS only, no frame; also for sign-in, not-found, redirects and the API", async ({ page }) => {
  await signIn(page, ADMIN);
  for (const url of ["/", "/no-such-page", "/no-such-picture.png", "/login"]) {
    const [a, b] = [await policyOf(page, url), await policyOf(page, url)];
    for (const d of ["default-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'"]) expect(a, url).toContain(d);
    expect(/script-src [^;]*/.exec(a)![0], url).not.toMatch(/unsafe|https?:|\*/);
    expect(a, url).not.toBe(b);
    expect((await page.request.get(url, { maxRedirects: 0 })).headers()["strict-transport-security"], url).toBe("max-age=86400");
  }
  // The nonce on the scripts is the one of the answer that brings them.
  const r = await page.request.get("/no-such-page");
  const nonce = /'nonce-([^']+)'/.exec(r.headers()["content-security-policy"])![1];
  const scripts = (await r.text()).match(/<script\b[^>]*>/g)!;
  expect(scripts.length).toBeGreaterThan(0);
  expect(scripts.filter((s) => !s.includes(`nonce="${nonce}"`))).toEqual([]);
  expect(await policyOf(page, "/api/v1/health")).toContain("default-src 'none'");
  await page.context().clearCookies();
  const redirect = await page.request.get("/sales", { maxRedirects: 0 });
  expect(redirect.status()).toBe(307);
  expect(redirect.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
});

test("a page does not hand its visitor's own policy header on", async ({ page }) => {
  // A visitor cannot choose the nonce: the policy of the request is replaced, never read.
  const r = await page.request.get("/login", { headers: { "Content-Security-Policy": "script-src 'nonce-chosen'" } });
  expect(r.headers()["content-security-policy"]).not.toContain("chosen");
  expect(await r.text()).not.toContain('nonce="chosen"');
});

test("scripts, handlers, styles, frames and pictures put into a page from outside do not run or load", async ({ page }) => {
  // The foreign site: a real server on this machine, so what the browser asks of it is counted there.
  const asked: string[] = [];
  const foreign = createServer((q, r) => { asked.push(q.url!); r.end(); });
  await new Promise<void>((ok) => foreign.listen(0, "127.0.0.1", ok));
  const site = `http://127.0.0.1:${(foreign.address() as AddressInfo).port}`;
  await page.route("**/login", async (route) => {
    const response = await route.fetch(); // the application's real answer and headers, with foreign HTML added
    const body = (await response.text()).replace(/<body[^>]*>/, (b) => `${b}
      <script>window.__ran = ["inline"]</script>
      <script nonce="guess">window.__ran = ["guessed nonce"]</script>
      <img src="/none.png" onerror="window.__ran = ['handler']">
      <script src="${site}/x.js"></script>
      <img src="${site}/x.png">
      <iframe src="${site}/"></iframe>
      <style>body { outline: 7px solid red }</style>`);
    await route.fulfill({ response, body });
  });
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await page.evaluate(() => {
    const a = document.createElement("a");
    a.href = "javascript:window.__ran=['link']";
    document.body.append(a);
    a.click();
  });
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as unknown as { __ran?: string[] }).__ran)).toBeUndefined();
  expect(await page.evaluate(() => getComputedStyle(document.body).outlineWidth)).not.toBe("7px");
  expect(asked).toEqual([]);
  await page.request.get(`${site}/control`);
  expect(asked).toEqual(["/control"]); // the counter counts
  foreign.close();
  // This is also the control for ./test: it does see what is blocked.
  const seen = takeBlocked().join("\n");
  for (const what of ["script-src-elem", "script-src-attr", "img-src", "frame-src", "style-src-elem"]) expect(seen).toContain(what);
});
