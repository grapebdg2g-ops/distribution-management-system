import { execFileSync } from "node:child_process";
import { test, expect, type Page } from "@playwright/test";
import { testWriteKey } from "../test-write-key";
import { appUrl } from "../app-url";
import { signIn } from "./session";

/**
 * Phase 5 Step 10a (docs/PHASE5_STEP10A_PLAN.md §6): a wrong commission payment is reversed by another user and paid
 * again; above the approval limit the reversal is asked for and approved. Runs last: the users come from earlier specs.
 */
const ADMIN = { username: "superadmin", password: "Admin@67890xyz" };
const SALMA = { username: "salma", password: "SalmaPass2026" }; // Accountant: records the payments
const E2E_DB = process.env.E2E_DATABASE_URL ?? (process.env.TEST_DATABASE_URL ?? "").replace(/dms_test(\b|$)/, "dms_e2e");
const PAGE = "/sr/commission/payments";

async function pay(page: Page, amount: string) {
  await page.getByRole("button", { name: "Pay commission" }).click();
  const dlg = page.getByRole("dialog", { name: "Pay commission" });
  const rep = dlg.getByLabel("SR / DSR");
  await rep.selectOption((await rep.locator("option").filter({ hasText: "Commission Rep" }).getAttribute("value"))!);
  await dlg.getByLabel("Amount (৳)").fill(amount);
  await dlg.getByRole("button", { name: "Post payment" }).click();
  await expect(dlg).toBeHidden();
}
const row = (page: Page, amount: string) => page.getByRole("row").filter({ hasText: "CMP-" }).filter({ hasText: amount });
const owed = (page: Page, amount: string) => expect(page.getByRole("row", { name: /^Commission Rep/ }).first()).toContainText(amount);

test.describe.serial("Phase 5 Step 10a: commission payment reversal", () => {
  test("a wrong payment is reversed by another user, then the right one is paid", async ({ page }) => {
    const out = execFileSync("npx", ["tsx", "--conditions=react-server", "tests/e2e/earn-commission.ts"], {
      env: { ...process.env, DATABASE_URL: appUrl(E2E_DB), DMS_DB_WRITE_KEY: testWriteKey(E2E_DB) }, encoding: "utf8",
    });
    expect(out).toContain("RESULT ok");
    await signIn(page, SALMA);
    await page.goto(PAGE);
    await owed(page, "100,000.00");
    await pay(page, "5000");
    await expect(row(page, "5,000.00")).toContainText("you recorded it: another user reverses");
    await expect(row(page, "5,000.00").getByRole("button")).toHaveCount(0);

    await signIn(page, ADMIN);
    await page.goto(PAGE);
    await owed(page, "95,000.00");
    await row(page, "5,000.00").getByRole("button", { name: "Reverse" }).click();
    const dlg = page.getByRole("dialog", { name: /Reverse commission payment CMP-/ });
    await expect(dlg).toContainText("only when the money is really back in the account");
    await dlg.getByRole("button", { name: "Reverse" }).click();
    await expect(dlg.getByText(/at least 5 characters/).first()).toBeVisible();
    await dlg.getByLabel("Reason").fill("Wrong amount paid");
    await dlg.getByRole("button", { name: "Reverse" }).click();
    await expect(dlg).toBeHidden();
    await expect(row(page, "5,000.00")).toContainText(/Reversed by CPR-.*Wrong amount paid/);
    await owed(page, "100,000.00");

    await signIn(page, SALMA);
    await page.goto(PAGE);
    await pay(page, "4000");
    await owed(page, "96,000.00");
  });

  test("above the approval limit the recorder asks and another user approves", async ({ page }) => {
    await signIn(page, SALMA);
    await page.goto(PAGE);
    await pay(page, "60000");
    await row(page, "60,000.00").getByRole("button", { name: "Request reversal" }).click();
    const dlg = page.getByRole("dialog", { name: /Reverse commission payment CMP-/ });
    await dlg.getByLabel("Reason").fill("Paid to the wrong SR");
    await dlg.getByRole("button", { name: "Send for approval" }).click();
    // The list refreshes: the row now shows the waiting request in place of the button.
    await row(page, "60,000.00").getByRole("link", { name: "reversal waiting for approval" }).click();
    const own = page.getByRole("row", { name: /Commission payment reversal/ });
    await expect(own).toContainText("Your request: another user must decide");

    await signIn(page, ADMIN);
    await page.goto("/sr/approvals");
    await page.getByRole("row", { name: /Commission payment reversal/ }).getByRole("button", { name: "Approve" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await page.goto(PAGE);
    await expect(row(page, "60,000.00")).toContainText(/Reversed by CPR-.*Paid to the wrong SR/);
    await owed(page, "96,000.00");
    await page.screenshot({ path: "test-results/commission-payments.png", fullPage: true });
  });
});
