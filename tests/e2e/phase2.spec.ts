import { test, expect, type Page } from "@playwright/test";

/** Runs after phase1.spec.ts, which sets these passwords and creates "rina" (Data Entry Operator). */
const ADMIN = { username: "superadmin", password: "Admin@67890xyz" };
const RINA = { username: "rina", password: "RinaPass2026" };
const SALMA = { username: "salma", password: "SalmaPass2026" }; // Accountant, created below

/** Today's date in Dhaka as DD-MM-YYYY, shifted by `days`. */
function dhakaDMY(days = 0) {
  const d = new Date(Date.now() + 6 * 3600_000 + days * 86_400_000);
  return `${String(d.getUTCDate()).padStart(2, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${d.getUTCFullYear()}`;
}

async function signIn(page: Page, who: { username: string; password: string }) {
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(who.username);
  await page.locator("#password").fill(who.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

test.describe.serial("Phase 2 inventory & purchasing", () => {
  test("sidebar shows the Phase 2 modules", async ({ page }) => {
    await signIn(page, ADMIN);
    const nav = page.getByRole("navigation", { name: "Main navigation" });
    for (const name of ["Products", "Products Receive", "Stock", "Supplier"]) await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
  });

  test("master data: category, unit choice, product and supplier", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/products/categories");
    await page.getByRole("button", { name: "New category" }).click();
    let dlg = page.getByRole("dialog", { name: "New category" });
    await dlg.getByLabel("Name").fill("Beverages");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("cell", { name: "Beverages", exact: true })).toBeVisible();

    await page.goto("/products");
    await page.getByRole("button", { name: "New product" }).click();
    dlg = page.getByRole("dialog", { name: "New product" });
    await dlg.getByLabel("Product name").fill("Mango Juice 250ml");
    await dlg.getByLabel(/^Category/).selectOption({ label: "Beverages" });
    await dlg.getByLabel(/^Unit/).selectOption({ label: "Piece (pcs)" });
    await dlg.getByLabel("Purchase price (৳)").fill("18.50");
    await dlg.getByLabel("Wholesale price (৳)").fill("21");
    await dlg.getByLabel("Retail price (৳)").fill("25");
    await dlg.getByLabel("Minimum stock").fill("10");
    await dlg.getByRole("button", { name: "Create product" }).click();
    await expect(page.getByRole("cell", { name: "P00001" })).toBeVisible();

    // server-side validation errors are shown on the field
    await page.goto("/suppliers");
    await page.getByRole("button", { name: "New supplier" }).click();
    dlg = page.getByRole("dialog", { name: "New supplier" });
    await dlg.getByLabel("Company name").fill("Karim Traders");
    await dlg.getByLabel("Mobile").fill("12345");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(dlg.getByText(/valid Bangladeshi mobile/).first()).toBeVisible();
    await dlg.getByLabel("Mobile").fill("01711000000");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("link", { name: "Karim Traders" })).toBeVisible();
  });

  test("cash opening balance is imported, then posted only when an accountant approves it", async ({ page, browser }) => {
    await signIn(page, ADMIN);
    // An accountant to approve it (the uploader cannot approve their own file)
    await page.goto("/users");
    await page.getByRole("button", { name: "New user" }).click();
    const udlg = page.getByRole("dialog", { name: "Create user" });
    await udlg.getByLabel("Full name").fill("Salma Akter");
    await udlg.getByLabel("Username").fill("salma");
    await udlg.getByLabel("Mobile").fill("01812345678");
    await udlg.getByLabel("Role").selectOption({ label: "Accountant" });
    await udlg.getByLabel("Temporary password").fill("Temp123456");
    await udlg.getByRole("button", { name: "Create user" }).click();
    await expect(page.getByRole("cell", { name: "Salma Akter", exact: true })).toBeVisible();

    await page.goto("/products/import");
    await page.getByLabel("What are you importing?").selectOption("MONEY_ACCOUNT_OPENING_BALANCES");
    await page.getByLabel(/^File/).setInputFiles({
      name: "cash.csv", mimeType: "text/csv",
      buffer: Buffer.from("Account Name,Type,Bank / Provider,Account Number,Branch,Opening Balance\nCash in Hand,,,,,50000\nPetty Cash,CASH,,,,500\n"),
    });
    await page.getByRole("button", { name: "Check file" }).click();
    await expect(page.getByText(/Use the existing cash account/)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Import/ })).toHaveCount(0); // never imported directly
    await page.getByRole("button", { name: "Submit for approval" }).click();
    await page.getByRole("dialog", { name: "Submit for approval?" }).getByRole("button", { name: "Submit for approval" }).click();
    await expect(page.getByText(/Submitted for approval by/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
    const importUrl = page.url();

    const acc = await (await browser.newContext()).newPage();
    await acc.goto("/login");
    await acc.getByLabel("Username or email").fill("salma");
    await acc.locator("#password").fill("Temp123456");
    await acc.getByRole("button", { name: "Sign in" }).click();
    await acc.locator("#currentPassword").fill("Temp123456");
    await acc.locator("#newPassword").fill(SALMA.password);
    await acc.locator("#confirmPassword").fill(SALMA.password);
    await acc.getByRole("button", { name: "Change password" }).click();
    await expect(acc.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    await acc.goto("/stock/approvals");
    await acc.getByRole("row", { name: /Cash & bank opening balances as of/ }).getByRole("button", { name: "Approve" }).click();
    await acc.getByRole("dialog", { name: /Approve/ }).getByRole("button", { name: "Approve" }).click();
    await expect(acc.getByText("Nothing waiting for approval.")).toBeVisible();

    await page.goto(importUrl);
    await expect(page.getByText(/Imported 1 row\(s\).*Journal JE-/)).toBeVisible();
  });

  test("purchase with landed cost: draft, post with part payment, stock and supplier balance update", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/purchases/new");
    await page.getByLabel(/^Supplier( \*)?$/).selectOption({ label: "Karim Traders (S00001)" });
    await page.getByLabel("Supplier invoice no.").fill("KT-1001");
    await page.getByRole("combobox", { name: "Add product" }).fill("Mango");
    await page.getByRole("option", { name: /Mango Juice 250ml/ }).click();
    await page.getByLabel("Quantity of Mango Juice 250ml").fill("100");
    await page.getByLabel("Rate of Mango Juice 250ml").fill("18");
    await page.getByRole("button", { name: "Add cost" }).click();
    await page.getByLabel("Description").fill("Transport");
    await page.getByLabel("Amount (৳)").fill("200");
    await expect(page.getByText("৳ 2,000.00").first()).toBeVisible(); // payable 1800 + 200 transport billed by supplier
    await page.getByRole("button", { name: "Save as draft" }).click();
    await expect(page.getByRole("heading", { name: "Draft purchase" })).toBeVisible();

    // Cash in Hand holds the approved ৳ 50,000 opening balance: more than that is blocked (default policy).
    await page.getByRole("button", { name: "Post purchase" }).click();
    const dlg = page.getByRole("dialog", { name: "Post purchase" });
    await dlg.getByLabel("Paid now (৳)").fill("60000");
    await dlg.getByRole("button", { name: "Post" }).click();
    await expect(dlg.getByRole("alert").first()).toContainText(/Not enough money in Cash in Hand/);
    await expect(dlg.getByLabel(/Reason for letting the account go below zero/)).toHaveCount(0);
    await dlg.getByLabel("Paid now (৳)").fill("500");
    await dlg.getByRole("button", { name: "Post" }).click();
    await expect(page.getByRole("heading", { name: /Purchase PUR-\d{4}-000001/ })).toBeVisible();
    await expect(page.getByText("partly paid")).toBeVisible();
    await expect(page.getByText("20.0000")).toBeVisible(); // landed unit cost (18 + 2 transport)
    await expect(page.getByTestId("cost-allocation")).toHaveText("Shared by line value (recorded at posting)");
    await page.screenshot({ path: "test-results/purchase.png", fullPage: true });

    await page.goto("/stock");
    const row = page.getByRole("row", { name: /Mango Juice 250ml/ });
    await expect(row).toContainText("100.000");
    await expect(row).toContainText("2,000.00");
    await expect(page.getByText(/Stock ledger ৳ 2,000.00 = Inventory account ৳ 2,000.00/)).toBeVisible();

    await page.goto("/suppliers");
    await expect(page.getByRole("row", { name: /Karim Traders/ })).toContainText("1,500.00");
  });

  test("partial purchase return credits the supplier and reduces stock", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/purchases");
    await page.getByRole("link", { name: /PUR-\d{4}-000001/ }).click();
    await page.getByRole("link", { name: "Return goods" }).click();
    await page.getByLabel("Return quantity of Mango Juice 250ml").fill("10");
    await page.getByLabel("Reason").fill("Damaged cartons");
    await page.getByRole("button", { name: "Save return as draft" }).click();
    await expect(page.getByRole("heading", { name: "Draft purchase return" })).toBeVisible();
    await page.getByRole("button", { name: "Post return" }).click();
    await expect(page.getByRole("heading", { name: /Purchase return PR-\d{4}-000001/ })).toBeVisible();
    await page.goto("/stock/movements");
    await expect(page.getByRole("row", { name: /Purchase return/ })).toContainText("-10.000");
    await page.goto("/suppliers");
    await expect(page.getByRole("row", { name: /Karim Traders/ })).toContainText("1,320.00"); // 1500 − 10 × 18
  });

  test("stock adjustment needs another user's approval", async ({ page, browser }) => {
    await signIn(page, RINA);
    await page.goto("/stock/adjustments/new");
    await page.getByLabel("Reason").selectOption({ label: "Damaged" });
    await page.getByRole("combobox", { name: "Add product" }).fill("Mango");
    await page.getByRole("option", { name: /Mango Juice 250ml/ }).click();
    await page.getByLabel("Quantity of Mango Juice 250ml").fill("5");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByRole("heading", { name: "Draft stock adjustment" })).toBeVisible();
    await page.getByRole("button", { name: "Submit for approval" }).click();
    await expect(page.getByText("awaiting approval")).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);

    const admin = await (await browser.newContext()).newPage();
    await signIn(admin, ADMIN);
    await admin.goto("/stock/approvals");
    await admin.getByRole("row", { name: /Damaged adjustment/ }).getByRole("button", { name: "Approve" }).click();
    await admin.getByRole("dialog", { name: /Approve/ }).getByRole("button", { name: "Approve" }).click();
    await expect(admin.getByText("Nothing waiting for approval.")).toBeVisible();
    await admin.goto("/stock");
    await expect(admin.getByRole("row", { name: /Mango Juice 250ml/ })).toContainText("85.000");
  });

  test("CSV import: preview with duplicates and errors, then commit", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/products/import");
    await page.getByLabel("What are you importing?").selectOption("SUPPLIERS");
    await page.getByLabel(/^File/).setInputFiles({
      name: "suppliers.csv", mimeType: "text/csv",
      buffer: Buffer.from("Company Name,Mobile,Contact Person\nAkij Food,01811000000,Rahim\nKarim Again,01711000000,\nBad Phone,123,\n"),
    });
    await page.getByRole("button", { name: "Check file" }).click();
    await expect(page.getByText("ready to import")).toBeVisible();
    await expect(page.getByText(/already exists/)).toBeVisible();
    await expect(page.getByText(/valid Bangladeshi mobile/)).toBeVisible();
    await page.getByRole("button", { name: "Import 1 row(s)" }).click();
    await page.getByRole("dialog", { name: "Import the valid rows?" }).getByRole("button", { name: "Import 1 row(s)" }).click();
    await expect(page.getByText(/Imported 1 row/)).toBeVisible();
    await page.goto("/suppliers");
    await expect(page.getByRole("link", { name: "Akij Food" })).toBeVisible();
  });

  test("a back-dated purchase is refused and can be posted with today's date", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/purchases/new");
    const date = page.locator("#pf-date");
    await date.fill("");
    await date.pressSequentially(dhakaDMY(-1).replace(/-/g, "")); // Mango has moved today
    await expect(date).toHaveValue(dhakaDMY(-1));
    await page.getByLabel(/^Supplier( \*)?$/).selectOption({ label: "Karim Traders (S00001)" });
    await page.getByLabel("Supplier invoice no.").fill("KT-1002");
    await page.getByRole("combobox", { name: "Add product" }).fill("Mango");
    await page.getByRole("option", { name: /Mango Juice 250ml/ }).click();
    await page.getByLabel("Quantity of Mango Juice 250ml").fill("1");
    await page.getByLabel("Rate of Mango Juice 250ml").fill("18");
    await page.getByRole("button", { name: "Save as draft" }).click();
    await expect(page.getByRole("heading", { name: "Draft purchase" })).toBeVisible();
    await page.getByRole("button", { name: "Post purchase" }).click();
    const dlg = page.getByRole("dialog", { name: "Post purchase" });
    await dlg.getByRole("button", { name: "Post" }).click();
    await expect(dlg.getByRole("alert").first()).toContainText("Back-dated stock entries are not allowed");
    await dlg.getByTestId("use-today-date").click();
    await expect(page.getByRole("heading", { name: /Purchase PUR-\d{4}-000002/ })).toBeVisible();
    await expect(page.getByText(dhakaDMY(0)).first()).toBeVisible();
  });

  test("stock valuation exports as CSV", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/stock");
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export CSV" }).click()]);
    expect(download.suggestedFilename()).toBe("stock-valuation-current.csv");
    await page.screenshot({ path: "test-results/stock.png", fullPage: true });
  });
});

test.describe("date fields", () => {
  // A native date input would follow this locale and show MM/DD/YYYY.
  test.use({ locale: "en-US", timezoneId: "America/New_York" });

  test("show and accept DD-MM-YYYY whatever the browser locale", async ({ page }) => {
    await signIn(page, ADMIN);

    // Typing digits fills in the dashes; the URL keeps the wire format.
    await page.goto("/stock");
    const asOf = page.getByLabel("Value stock as of date", { exact: true });
    await asOf.pressSequentially("01012026");
    await expect(asOf).toHaveValue("01-01-2026");
    await expect(page).toHaveURL(/asOf=2026-01-01/);
    await page.reload();
    await expect(page.getByLabel("Value stock as of date", { exact: true })).toHaveValue("01-01-2026");

    // A form field defaults to today in DD-MM-YYYY, rejects impossible dates, and the calendar picks one.
    await page.goto("/purchases/new");
    const date = page.getByLabel(/^Date/);
    await expect(date).toHaveValue(/^\d{2}-\d{2}-\d{4}$/);
    await date.fill("");
    await date.pressSequentially("31022026");
    await expect(date).toHaveAttribute("aria-invalid", "true");
    await page.getByLabel(/^Supplier invoice/).click();
    await expect(date).toHaveValue(""); // half-typed or impossible dates are not kept
    await page.getByRole("button", { name: "Choose date from calendar" }).click();
    const cal = page.getByRole("dialog", { name: "Calendar" });
    await cal.getByRole("button", { name: "Previous month" }).click();
    const first = cal.getByRole("button", { name: /^01-\d{2}-\d{4}$/ });
    const label = await first.getAttribute("aria-label");
    await first.click();
    await expect(cal).toBeHidden();
    await expect(date).toHaveValue(label!);
  });
});
