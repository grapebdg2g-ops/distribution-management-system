import { test, expect, type Browser, type Page } from "@playwright/test";
import pg from "pg";
import { rememberSession, signIn } from "./session";

/**
 * Phase 5 Step 6f (docs/PHASE5_STEP6F_PLAN.md §3): staff and salary end to end — the scenarios of the Step 6 plan
 * §12 plus the 6e reports, payslip and sheet print. Runs after the phase 1–5 specs (users superadmin, salma =
 * Accountant, karim = Admin, rina = Data Entry, nasir = SR). The salary month is the previous calendar month in
 * Asia/Dhaka, computed at run time (approval needs the month to have ended, P7); payments are dated today.
 * Synthetic names only.
 *
 * The phase 1–5 specs use all 30 sign-ins that one address may make in 15 minutes (the login rate limit, unchanged;
 * covered by tests/integration/auth.test.ts, "rate-limits login attempts per IP"). Before this spec the per-address counter in the E2E
 * database is cleared, as if the 15-minute window had passed; the application is not changed. A first sign-in's
 * session is kept after the password change, so each new user signs in once.
 */
test.beforeAll(async () => {
  const url = process.env.E2E_DATABASE_URL ?? (process.env.TEST_DATABASE_URL ?? "").replace(/dms_test(\b|$)/, "dms_e2e");
  if (!/e2e/i.test(new URL(url).pathname)) throw new Error("Refusing to touch a database whose name does not contain 'e2e'");
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try { await db.query(`DELETE FROM "rate_limits" WHERE "key" LIKE 'login:ip:%'`); } finally { await db.end(); }
});
const ADMIN = { username: "superadmin", password: "Admin@67890xyz" };
const SALMA = { username: "salma", password: "SalmaPass2026" }; // Accountant: salary maker and payment recorder
const KARIM = { username: "karim", password: "KarimPass2026" }; // Admin (phase 4 spec)
const RINA = { username: "rina", password: "RinaPass2026" }; // Data Entry Operator
const NASIR = { username: "nasir", password: "NasirPass2026" }; // SR self-service
const MANAGER = { username: "mona", password: "MonaPass2026" };
const SALES_MANAGER = { username: "sabbir", password: "SabbirPass2026" };
const VIEWER = { username: "viewer", password: "ViewerPass2026" }; // custom role: salary:VIEW only

const dhaka = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const TODAY = dhaka(new Date());
const MONTH = (() => {
  const [y, m] = TODAY.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
})();
const MONTH_LABEL = new Date(`${MONTH}-15T00:00:00Z`).toLocaleString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }) // e.g. "Nov 2026", as the app shows it;
const STAFF_A = "E2E Staff A";
const STAFF_B = "E2E Staff B";
let sheetUrl = "";
let sheetNo = "";
let lineA = "";
const ids: { cash?: string; cashCoa?: string; bigPayment?: string; smallPayment?: string } = {};

/** A mutating API call from the signed-in page, as the app's own client sends it (CSRF header from the cookie). */
async function apiPost(page: Page, path: string, body: unknown) {
  return page.evaluate(async ([p, b]) => {
    const csrf = document.cookie.match(/(?:^|;\s*)dms_csrf=([^;]+)/)?.[1] ?? "";
    const r = await fetch(p as string, { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": decodeURIComponent(csrf), "idempotency-key": crypto.randomUUID() }, body: JSON.stringify(b) });
    return { status: r.status, json: await r.json().catch(() => null) };
  }, [path, body] as const);
}
async function apiGet<T>(page: Page, path: string): Promise<T> {
  const r = await page.request.get(path);
  expect(r.status(), path).toBe(200);
  return ((await r.json()) as { data: T }).data;
}

async function createUser(page: Page, fullName: string, username: string, mobile: string, role: string) {
  await page.goto("/users");
  await page.getByRole("button", { name: "New user" }).click();
  const dlg = page.getByRole("dialog", { name: "Create user" });
  await dlg.getByLabel("Full name").fill(fullName);
  await dlg.getByLabel("Username").fill(username);
  await dlg.getByLabel("Mobile").fill(mobile);
  await dlg.getByLabel("Role").selectOption({ label: role });
  await dlg.getByLabel("Temporary password").fill("Temp123456");
  await dlg.getByRole("button", { name: "Create user" }).click();
  await expect(page.getByRole("cell", { name: fullName, exact: true })).toBeVisible();
}
async function firstLogin(browser: Browser, username: string, password: string) {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await p.goto("/login");
  await p.getByLabel("Username or email").fill(username);
  await p.locator("#password").fill("Temp123456");
  await p.getByRole("button", { name: "Sign in" }).click();
  await p.locator("#currentPassword").fill("Temp123456");
  await p.locator("#newPassword").fill(password);
  await p.locator("#confirmPassword").fill(password);
  await p.getByRole("button", { name: "Change password" }).click();
  await expect(p.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  rememberSession(username, await ctx.cookies());
  await ctx.close();
}
async function pick(select: import("@playwright/test").Locator, text: RegExp) {
  await expect(select.locator("option").filter({ hasText: text })).toHaveCount(1);
  await select.selectOption((await select.locator("option").filter({ hasText: text }).getAttribute("value"))!);
}
const denied = (page: Page) => expect(page.getByRole("heading", { name: "Access denied" })).toBeVisible();

test.describe.serial("Phase 5 Step 6: staff and salary", () => {
  test("setup: Manager, Sales Manager and a salary-view-only user; cash for the payments", async ({ page, browser }) => {
    test.setTimeout(120_000); // three users created and signed in for the first time
    // The payment date is today and the month before it must lie in an open financial year (stated limit, §3).
    expect(MONTH >= "2026-07", `salary month ${MONTH} is before the E2E financial year 2026-27`).toBe(true);
    await signIn(page, ADMIN);
    const role = await apiPost(page, "/api/v1/roles", { name: "Salary Viewer", description: "E2E: salary view only", permissions: ["dashboard:VIEW", "salary:VIEW"] });
    expect(role.status, JSON.stringify(role.json)).toBe(200);
    await createUser(page, "Mona Manager", MANAGER.username, "01812345691", "Manager");
    await createUser(page, "Sabbir Sales", SALES_MANAGER.username, "01812345692", "Sales Manager");
    await createUser(page, "Vina Viewer", VIEWER.username, "01812345693", "Salary Viewer");
    for (const u of [MANAGER, SALES_MANAGER, VIEWER]) await firstLogin(browser, u.username, u.password);
    // Enough cash for the month's net pay (the overdraw control stays as it is).
    const accounts = await apiGet<{ id: string; kind: string; coaId: string; name: string }[]>(page, "/api/v1/money-accounts");
    const cash = accounts.find((a) => a.name === "Cash in Hand")!;
    ids.cash = cash.id; ids.cashCoa = cash.coaId;
    const cats = await apiGet<{ id: string; name: string }[] | { rows: { id: string; name: string }[] }>(page, "/api/v1/income-categories");
    const cat = (Array.isArray(cats) ? cats : cats.rows).find((c) => c.name === "Other Income")!;
    const inc = await apiPost(page, "/api/v1/incomes", { date: TODAY, categoryId: cat.id, moneyAccountId: cash.id, amount: "150000", description: "E2E: cash for salary payments" });
    expect(inc.status, JSON.stringify(inc.json)).toBeLessThan(300);
  });

  test("E1: the Manager creates employees with a department; inactive without an exit date is refused (P2)", async ({ page }) => {
    await signIn(page, MANAGER);
    for (const [name, dept] of [[STAFF_A, "Warehouse"], [STAFF_B, "Delivery"]]) {
      await page.goto("/staff/new");
      await page.getByLabel("Name").fill(name);
      await page.getByLabel("Department").fill(dept);
      await page.getByLabel("Join date").fill("01-07-2026");
      await page.getByRole("button", { name: "Create employee" }).click();
      await expect(page).toHaveURL(/\/staff\/c[a-z0-9]+$/);
      await expect(page.getByRole("heading", { name })).toBeVisible();
    }
    await page.getByRole("button", { name: "Deactivate" }).click();
    const dlg = page.getByRole("dialog", { name: `Deactivate ${STAFF_B}` });
    await dlg.getByLabel("Reason").fill("Testing the exit-date rule");
    await dlg.getByRole("button", { name: "Deactivate" }).click();
    await expect(dlg.getByText(/exit date/i).first()).toBeVisible();
    await dlg.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("button", { name: "Deactivate" })).toBeVisible(); // still active
    await expect(page.getByText(/^active$/i).first()).toBeVisible();
  });

  test("E2: the Accountant adds structures, generates and submits the previous month's sheet", async ({ page }) => {
    await signIn(page, SALMA);
    await page.goto("/salary/structures");
    for (const [name, gross, comps] of [[STAFF_A, "60000", [["House rent", "ALLOWANCE", "2000"], ["Advance recovery", "DEDUCTION", "1000"]]], [STAFF_B, "20000", []]] as const) {
      await page.getByRole("button", { name: "New structure" }).click();
      const dlg = page.getByRole("dialog", { name: "New salary structure" });
      await pick(dlg.getByLabel("Employee"), new RegExp(name));
      await dlg.getByLabel("Effective from (month)").fill(MONTH);
      await dlg.getByLabel("Gross salary (৳)").fill(gross);
      for (const [i, [cname, type, amt]] of comps.entries()) {
        await dlg.getByRole("button", { name: "Add component" }).click();
        await dlg.getByLabel("Name").nth(i).fill(cname);
        await dlg.getByLabel("Type").nth(i).selectOption(type);
        await dlg.getByLabel("Amount (৳)").nth(i).fill(amt);
      }
      await dlg.getByRole("button", { name: "Save structure" }).click();
      await expect(dlg).toBeHidden();
    }
    await page.goto("/salary");
    await page.getByRole("button", { name: "Generate sheet" }).click();
    const gen = page.getByRole("dialog", { name: "Generate salary sheet" });
    await gen.getByLabel("Month").fill(MONTH);
    await gen.getByRole("button", { name: "Generate" }).click();
    await expect(page).toHaveURL(/\/salary\/c[a-z0-9]+$/);
    sheetUrl = new URL(page.url()).pathname;
    sheetNo = ((await page.getByRole("heading", { level: 1 }).textContent()) ?? "").match(/SAL-\d{4}-\d+/)![0];
    const rowA = page.getByRole("row").filter({ hasText: STAFF_A });
    await expect(rowA).toContainText("61,000.00"); // 60,000 + 2,000 − 1,000
    await expect(page.getByRole("row").filter({ hasText: STAFF_B })).toContainText("20,000.00");
    await expect(page.getByText("৳ 81,000.00").first()).toBeVisible();
    await page.getByRole("button", { name: "Submit for approval" }).click();
    await page.getByRole("dialog", { name: "Submit salary sheet" }).getByRole("button", { name: "Submit for approval" }).click();
    await expect(page.getByText("submitted", { exact: true }).first()).toBeVisible();
    // The maker cannot approve their own sheet (S7).
    await page.goto("/salary/approvals");
    const req = page.getByRole("row").filter({ hasText: sheetNo });
    await expect(req).toHaveCount(1);
    await expect(req.getByRole("button", { name: "Approve and post" })).toHaveCount(0);
  });

  test("E3: an Admin who is not a maker approves; the sheet is posted with its journal", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/salary/approvals");
    const req = page.getByRole("row").filter({ hasText: sheetNo });
    await req.getByRole("button", { name: "Approve and post" }).click();
    await page.getByRole("dialog", { name: "Approve and post?" }).getByRole("button", { name: "Approve and post" }).click();
    await expect(req).toHaveCount(0); // the list shows pending requests by default
    await page.goto(sheetUrl);
    await expect(page.getByText("posted", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/^JE-/).first()).toBeVisible();
  });

  test("E4: the Accountant records a partial and a full payment; unpaid amounts follow", async ({ page }) => {
    await signIn(page, SALMA);
    await page.goto(sheetUrl);
    for (const [name, amount] of [[STAFF_A, "55000"], [STAFF_B, "20000"]] as const) {
      await page.getByRole("row").filter({ hasText: name }).getByRole("button", { name: "Pay" }).click();
      const dlg = page.getByRole("dialog", { name: new RegExp(`^Pay salary — ${name}`) });
      await pick(dlg.getByLabel("Paid from"), /Cash in Hand/);
      await dlg.getByLabel("Amount (৳)").fill(amount);
      await dlg.getByLabel("Date").fill(TODAY);
      await dlg.getByLabel("Reference").fill(`E2E-${name.slice(-1)}`);
      await dlg.getByRole("button", { name: "Record payment" }).click();
      await expect(dlg).toBeHidden();
    }
    await expect(page.getByText("৳ 6,000.00").first()).toBeVisible(); // unpaid: 61,000 − 55,000
    const payments = page.getByRole("row").filter({ has: page.getByRole("link", { name: /^SLP-/ }) });
    await expect(payments).toHaveCount(2);
    ids.bigPayment = (await payments.filter({ hasText: "55,000.00" }).getByRole("link").getAttribute("href"))!;
    ids.smallPayment = (await payments.filter({ hasText: "20,000.00" }).getByRole("link").getAttribute("href"))!;
    lineA = (await page.getByRole("row").filter({ hasText: STAFF_A }).getByRole("link", { name: "Payslip" }).getAttribute("href"))!;
    await page.goto(ids.bigPayment);
    await expect(page.getByText("E2E-A")).toBeVisible();
  });

  test("E5: above the threshold the recorder may only request a reversal; another user reverses a smaller one (P5, Q1)", async ({ page }) => {
    await signIn(page, SALMA);
    await page.goto(ids.bigPayment!);
    await expect(page.getByRole("button", { name: "Request reversal" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Reverse payment" })).toHaveCount(0);
    await page.goto(ids.smallPayment!);
    await expect(page.getByRole("button", { name: "Reverse payment" })).toHaveCount(0); // the recorder (P5)
    await expect(page.getByRole("button", { name: "Request reversal" })).toHaveCount(0);

    await signIn(page, KARIM);
    await page.goto(ids.smallPayment!);
    await page.getByRole("button", { name: "Reverse payment" }).click();
    const dlg = page.getByRole("dialog", { name: /^Reverse payment: SLP-/ });
    await dlg.getByLabel("Reason").fill("Paid to the wrong employee");
    await dlg.getByRole("button", { name: "Reverse payment" }).click();
    // The page refreshes with the payment reversed (the dialog closes with the button).
    await expect(page.getByText(/Reversed by SPR-.*Karim Admin.*unpaid again/)).toBeVisible();
    await page.goto(sheetUrl);
    await expect(page.getByRole("row").filter({ hasText: STAFF_B }).getByRole("button", { name: "Pay" })).toBeVisible(); // unpaid again
  });

  test("E6: the payslip shows pay, components and payments, with Print, and no identity number", async ({ page }) => {
    await signIn(page, SALMA);
    await page.goto(sheetUrl);
    await page.getByRole("row").filter({ hasText: STAFF_A }).getByRole("link", { name: "Payslip" }).click();
    await expect(page).toHaveURL(/\/salary\/payslips\/c[a-z0-9]+$/);
    for (const t of [STAFF_A, MONTH_LABEL, "60,000.00", "House rent", "Advance recovery", "61,000.00", "55,000.00"]) await expect(page.getByText(t).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /Print/ })).toBeVisible();
    await expect(page.getByText(/\bNID\b/)).toHaveCount(0);
  });

  test("E7: the sheet print needs salary:PRINT; a view-only user is refused", async ({ page }) => {
    await signIn(page, SALMA);
    await page.goto(`${sheetUrl}/print`);
    await expect(page.getByText(STAFF_A).first()).toBeVisible();
    await expect(page.getByText("81,000.00").first()).toBeVisible();
    await signIn(page, VIEWER);
    await page.goto(sheetUrl);
    await expect(page.getByRole("link", { name: "Print sheet" })).toHaveCount(0);
    await page.goto(`${sheetUrl}/print`);
    await denied(page);
  });

  test("E8: salary reports — the unpaid total equals the 2410 balance; CSV export downloads", async ({ page }) => {
    await signIn(page, SALMA);
    await page.goto("/salary/reports");
    const total = page.getByRole("row").filter({ hasText: "Total unpaid" }).getByRole("cell").last();
    const ledger = page.getByRole("row").filter({ hasText: "2410 Salaries Payable (Payroll) balance" }).getByRole("cell").last();
    await expect(total).toContainText("26,000.00"); // 6,000 (A) + 20,000 (B, reversed)
    expect(await ledger.textContent()).toBe(await total.textContent());
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: /Export CSV/ }).click()]);
    const body = await (await download.createReadStream()).toArray().then((c) => Buffer.concat(c).toString("utf8"));
    expect(body).toContain(STAFF_A);
  });

  test("E9: the Manager's cashbook shows one 'Salary — restricted' row per date; the balance matches", async ({ page }) => {
    const q = `moneyAccountId=${ids.cash}&from=${MONTH}-01&to=${TODAY}`;
    await signIn(page, SALMA);
    const full = await apiGet<{ closing: string; rows: { description?: string }[] }>(page, `/api/v1/accounting/reports/cashbook?${q}`);
    await signIn(page, MANAGER);
    const masked = await apiGet<{ closing: string; rows: { description?: string }[] }>(page, `/api/v1/accounting/reports/cashbook?${q}`);
    expect(masked.closing).toBe(full.closing);
    await page.goto(`/accounting/statements/cashbook?${q}`);
    await expect(page.getByText("Salary — restricted")).toHaveCount(1); // two payments and a reversal, one date
    for (const t of [STAFF_A, STAFF_B, "SLP-", "SPR-", "E2E-A"]) await expect(page.getByText(t)).toHaveCount(0);
  });

  test("E10: the Manager's audit log shows salary entries as restricted", async ({ page }) => {
    await signIn(page, MANAGER);
    await page.goto("/settings/audit-logs");
    await expect(page.getByText("Salary — restricted").first()).toBeVisible();
    for (const t of ["SAL-2627-", "SLP-2627-", "SPR-2627-"]) await expect(page.getByText(t)).toHaveCount(0);
  });

  test("E11: Sales Manager, Data Entry and SR cannot open salary pages; no Staff menu", async ({ page }) => {
    for (const who of [SALES_MANAGER, RINA, NASIR]) {
      await signIn(page, who);
      await expect(page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Salary" })).toHaveCount(0);
      for (const url of ["/salary", "/salary/reports", sheetUrl, lineA, `${sheetUrl}/print`]) {
        await page.goto(url);
        await denied(page);
      }
    }
  });
});
