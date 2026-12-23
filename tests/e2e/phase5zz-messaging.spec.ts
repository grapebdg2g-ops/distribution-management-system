import { execFileSync } from "node:child_process";
import { test, expect, type Page } from "@playwright/test";
import { testWriteKey } from "../test-write-key";
import { appUrl } from "../app-url";
import { signIn } from "./session";

/**
 * Phase 5 Step 7c (docs/PHASE5_STEP7_PLAN.md §9): messaging end to end. Runs after the salary spec, which creates the
 * Sales Manager "sabbir". The server has a dummy SMTP host (playwright.config.ts), so e-mail is queued; the worker
 * run here uses an in-memory transport. No SMS or e-mail leaves the machine. Synthetic names only.
 */
const ADMIN = { username: "superadmin", password: "Admin@67890xyz" };
const RINA = { username: "rina", password: "RinaPass2026" }; // Data Entry Operator: no messaging permission
const NASIR = { username: "nasir", password: "NasirPass2026" }; // SR self-service
const SALES_MANAGER = { username: "sabbir", password: "SabbirPass2026" };
const LOUD = "E2E Loud Store";
const QUIET = "E2E Quiet Store";
const E2E_DB = process.env.E2E_DATABASE_URL ?? (process.env.TEST_DATABASE_URL ?? "").replace(/dms_test(\b|$)/, "dms_e2e");
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
let batchUrl = "";

function runWorker(): { sent: number; retried: number; failed: number } {
  const out = execFileSync("npx", ["tsx", "--conditions=react-server", "tests/e2e/run-worker.ts"], {
    env: { ...process.env, DATABASE_URL: appUrl(E2E_DB), DMS_DB_WRITE_KEY: testWriteKey(E2E_DB), SMS_DRIVER: "log", SMTP_HOST: "smtp.e2e.invalid", SMTP_FROM: "no-reply@e2e.invalid", SMTP_USER: "", SMTP_PASSWORD: "" },
    encoding: "utf8",
  });
  return JSON.parse(out.match(/^RESULT (.*)$/m)![1]);
}

async function send<T>(page: Page, path: string, body: unknown): Promise<T> {
  const r = await page.evaluate(async ([p, b]) => {
    const csrf = document.cookie.match(/(?:^|;\s*)dms_csrf=([^;]+)/)?.[1] ?? "";
    const res = await fetch(p as string, { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": decodeURIComponent(csrf), "idempotency-key": crypto.randomUUID() }, body: JSON.stringify(b) });
    return { status: res.status, json: await res.json() };
  }, [path, body] as const);
  expect(r.status, `${path}: ${JSON.stringify(r.json)}`).toBeLessThan(300);
  return (r.json as { data: T }).data;
}
async function get<T>(page: Page, path: string): Promise<T> {
  const r = await page.request.get(path);
  expect(r.status(), path).toBe(200);
  return ((await r.json()) as { data: T }).data;
}

test.describe.serial("Phase 5 Step 7: messaging", () => {
  test("M1: a customer is opted out on the customer form", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/customers");
    for (const [name, mobile, optOut] of [[LOUD, "01811000701", false], [QUIET, "01811000702", true]] as const) {
      await page.getByRole("button", { name: "New customer" }).click();
      const dlg = page.getByRole("dialog", { name: "New customer" });
      await dlg.getByLabel(/^Name/).fill(name);
      await dlg.getByLabel("Mobile").fill(mobile);
      await dlg.getByLabel("Email").fill(`${mobile}@e2e.invalid`);
      await dlg.getByLabel("Type").selectOption("WHOLESALE");
      await dlg.getByLabel("Credit limit (৳)").fill("5000");
      if (optOut) { await dlg.getByLabel("No SMS (opted out)").check(); await dlg.getByLabel("No e-mail (opted out)").check(); }
      await dlg.getByRole("button", { name: "Save" }).click();
      await expect(dlg).toBeHidden();
    }
    await page.getByRole("link", { name: QUIET }).first().click();
    await expect(page.getByText("Opted out: SMS, e-mail")).toBeVisible();
  });

  test("M2: settings show each channel's state; payment messages are switched on", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/settings/notifications");
    await expect(page.getByText("configured", { exact: true })).toBeVisible();
    await expect(page.getByText("log-only", { exact: true })).toBeVisible();
    await expect(page.getByText("smtp.e2e.invalid")).toHaveCount(0);
    await expect(page.getByLabel("Send invoice SMS to customers")).toBeDisabled();
    await page.getByLabel("Send payment confirmation SMS").check();
    await page.getByLabel("E-mail payment confirmations to customers").check();
    await page.getByRole("button", { name: /^Save/ }).click();
    await expect(page.getByText("Settings saved.")).toBeVisible();
  });

  test("M3: a collection queues the payment messages; the worker logs the SMS and sends the e-mail in memory", async ({ page }) => {
    await signIn(page, ADMIN);
    // One credit invoice each, through the application's own API.
    const { rows } = await get<{ rows: { id: string; name: string }[] }>(page, "/api/v1/customers?search=E2E&pageSize=50");
    const products = await get<{ rows: { id: string; name: string }[] }>(page, "/api/v1/products?search=Mango&pageSize=50");
    for (const name of [LOUD, QUIET]) {
      const sale = await send<{ id: string }>(page, "/api/v1/sales", { date: TODAY, customerId: rows.find((c) => c.name === name)!.id, channel: "WHOLESALE", items: [{ productId: products.rows[0].id, qty: "1" }] });
      await send(page, `/api/v1/sales/${sale.id}/post`, {});
    }
    for (const [name, amount] of [[LOUD, "7"], [QUIET, "8"]] as const) {
      await page.goto(`/sales/collections/new?customerId=${rows.find((c) => c.name === name)!.id}`);
      await page.getByLabel("Amount (৳)").fill(amount);
      await page.getByRole("button", { name: "Record collection" }).click();
      await expect(page.getByRole("heading", { name: /Money receipt MR-/ })).toBeVisible();
    }
    await page.goto("/messaging");
    const mine = page.getByRole("row").filter({ hasText: "Payment received" });
    await expect(mine).toHaveCount(2); // the opted-out customer gets none
    await expect(mine.filter({ hasText: "Queued" })).toHaveCount(2);
    await expect(mine.filter({ hasText: "018••••0701" })).toHaveCount(1);

    expect(runWorker()).toEqual({ sent: 2, retried: 0, failed: 0 });
    await page.reload();
    await expect(mine.filter({ hasText: "018••••0701" })).toContainText("Logged only — no SMS provider");
    await expect(mine.filter({ hasText: "0•••@e2e.invalid" }).getByText("Sent", { exact: true })).toBeVisible();
    await mine.filter({ hasText: "018••••0701" }).getByRole("link", { name: "View" }).click();
    await expect(page.getByTestId("message-body")).toContainText(`Dear ${LOUD}, we received ৳ 7.00`);
    await page.goto("/messaging?status=LOGGED");
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "CSV" }).click()]);
    expect(file.suggestedFilename()).toBe("delivery-log.csv");
  });

  test("M4: a Sales Manager previews and queues reminders; the opted-out customer is skipped", async ({ page }) => {
    await signIn(page, SALES_MANAGER);
    await page.goto("/messaging");
    await page.getByRole("link", { name: "Due reminders" }).click();
    await expect(page.getByLabel("Overdue by at least (days)")).toHaveValue("7");
    await page.getByLabel("Overdue by at least (days)").fill("0"); // the test invoices are dated today
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(page.getByRole("row").filter({ hasText: LOUD })).toContainText("will be queued");
    await expect(page.getByRole("row").filter({ hasText: QUIET })).toContainText("skipped: opted out");
    // Changing a filter drops the preview, so what is confirmed is what was shown.
    await page.getByLabel("Minimum due (৳)").fill("1");
    await expect(page.getByRole("button", { name: /^Queue \d+ message/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Preview" }).click();
    await page.getByRole("button", { name: /^Queue \d+ message/ }).click();
    await page.getByRole("dialog", { name: "Queue these reminders?" }).getByRole("button", { name: "Queue reminders" }).click();
    await expect(page.getByRole("heading", { name: "Reminder batch MSG-000001" })).toBeVisible();
    batchUrl = page.url();
    await expect(page.getByRole("row").filter({ hasText: LOUD })).toContainText("Queued");
    await expect(page.getByRole("row").filter({ hasText: QUIET })).toContainText("opted out");
    await page.getByRole("link", { name: "Show in delivery log" }).click();
    await expect(page.getByRole("row").filter({ hasText: "MSG-000001" }).first()).toBeVisible();
  });

  test("M5: the worker logs the reminders; a second preview skips customers reminded recently", async ({ page }) => {
    expect(runWorker().failed).toBe(0);
    await signIn(page, ADMIN);
    await page.goto(batchUrl);
    await expect(page.getByRole("row").filter({ hasText: LOUD })).toContainText("Logged only — no SMS provider");
    await page.goto("/messaging/reminders");
    await expect(page.getByRole("row").filter({ hasText: "MSG-000001" })).toBeVisible();
    await page.getByLabel("Overdue by at least (days)").fill("0");
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(page.getByRole("row").filter({ hasText: LOUD })).toContainText("skipped: reminded within 7 days");
  });

  test("M6: template preview, an unknown placeholder is refused, a change is saved", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/messaging/templates");
    await page.getByRole("button", { name: /Edit Payment received.*SMS template/ }).click();
    const dlg = page.getByRole("dialog", { name: /Payment received.*SMS/ });
    await expect(dlg.getByTestId("template-preview")).toContainText("Dear Sample Customer");
    await dlg.getByLabel("Text").fill("Hello {{nobody}}");
    await expect(dlg.getByText(/Unknown placeholder: \{\{nobody\}\}/)).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Save" })).toBeDisabled();
    await dlg.getByLabel("Text").fill("Received Tk from {{customer_name}}, receipt {{receipt_no}}. {{company}}");
    await expect(dlg.getByText(/GSM-7: 1 SMS part/)).toBeVisible();
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(dlg).toBeHidden();
    await expect(page.getByText("Received Tk from {{customer_name}}")).toBeVisible();
  });

  test("M7: Data Entry and the SR cannot open any messaging page; the menu shows only to those who may", async ({ page }) => {
    for (const who of [RINA, NASIR]) {
      await signIn(page, who);
      await expect(page.getByRole("link", { name: "SMS & Email" })).toHaveCount(0);
      for (const path of ["/messaging", "/messaging/reminders", "/messaging/templates", batchUrl]) {
        await page.goto(path);
        await expect(page.getByText(/do not have (access|permission)|Access denied/i).first(), `${who.username} ${path}`).toBeVisible();
      }
      expect((await page.request.get("/api/v1/messaging/messages")).status()).toBe(403);
    }
    await signIn(page, ADMIN);
    await expect(page.getByRole("link", { name: "SMS & Email" })).toHaveCount(1); // Step 9: DELIVERED_PHASE = 5
  });
});
