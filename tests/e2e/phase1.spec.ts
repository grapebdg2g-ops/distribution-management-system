import { test, expect, type Page } from "./test";

const NEW_ADMIN_PASSWORD = "Admin@67890xyz";

async function login(page: Page, username: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(username);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** Signs in and waits until the app has left the login page. */
async function signIn(page: Page, username: string, password: string) {
  await login(page, username, password);
  await expect(page).not.toHaveURL(/\/login/);
}

test.describe.serial("Phase 1 foundation", () => {
  test("unauthenticated users are redirected to login", async ({ page }) => {
    await page.goto("/settings");
    await expect(page).toHaveURL(/\/login\?next=%2Fsettings/);
  });

  test("wrong password shows an error", async ({ page }) => {
    await login(page, "superadmin", "wrong-password-1");
    await expect(page.getByText("Invalid username or password")).toBeVisible();
  });

  test("first login forces a password change, then shows the dashboard", async ({ page }) => {
    await login(page, "superadmin", "TestOnly-Seed-2026");
    await expect(page).toHaveURL(/\/change-password/);
    await page.goto("/");
    await expect(page).toHaveURL(/\/change-password/); // cannot skip
    await page.locator("#currentPassword").fill("TestOnly-Seed-2026");
    await page.locator("#newPassword").fill(NEW_ADMIN_PASSWORD);
    await page.locator("#confirmPassword").fill(NEW_ADMIN_PASSWORD);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page).toHaveURL("http://localhost:3100/");
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  });

  test("dashboard shows all card groups with real (zero) figures and the sidebar", async ({ page }) => {
    await signIn(page, "superadmin", NEW_ADMIN_PASSWORD);
    for (const t of ["Profile", "Sales Today", "Cash Transactions Today", "Overall Balance"]) {
      await expect(page.getByText(t, { exact: true })).toBeVisible();
    }
    await expect(page.getByText("Total Retailers & Dealers")).toBeVisible();
    await expect(page.getByText("Daily Sales — last 30 days")).toBeVisible();
    await expect(page.getByText("No posted sales in the last 30 days")).toBeVisible();
    await expect(page.getByText("Cash in Hand")).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Main navigation" });
    await expect(nav.getByRole("link", { name: "Dashboard" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "User Account" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Settings" })).toBeVisible();
    await expect(page.getByText("E2E Distribution Ltd").first()).toBeVisible();
    await page.screenshot({ path: "test-results/dashboard.png", fullPage: true });
  });

  test("top bar: information dialog and notifications work", async ({ page }) => {
    await signIn(page, "superadmin", NEW_ADMIN_PASSWORD);
    await page.getByRole("button", { name: "System information" }).click();
    await expect(page.getByText("Asia/Dhaka (UTC+06:00)")).toBeVisible();
    await page.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: /Notifications/ }).click();
    await expect(page.getByText("You're all caught up.")).toBeVisible();
  });

  test("admin creates a Data Entry Operator who sees only permitted menus", async ({ page, browser }) => {
    await signIn(page, "superadmin", NEW_ADMIN_PASSWORD);
    await page.goto("/users");
    await page.getByRole("button", { name: "New user" }).click();
    const dlg = page.getByRole("dialog", { name: "Create user" });
    await dlg.getByLabel("Full name").fill("Rina Begum");
    await dlg.getByLabel("Username").fill("rina");
    await dlg.getByLabel("Mobile").fill("01712345678");
    await dlg.getByLabel("Role").selectOption({ label: "Data Entry Operator" });
    await dlg.getByLabel("Temporary password").fill("Temp123456");
    await dlg.getByRole("button", { name: "Create user" }).click();
    await expect(page.getByRole("cell", { name: "Rina Begum", exact: true })).toBeVisible();

    const ctx = await browser.newContext();
    const p2 = await ctx.newPage();
    await login(p2, "rina", "Temp123456");
    await p2.locator("#currentPassword").fill("Temp123456");
    await p2.locator("#newPassword").fill("RinaPass2026");
    await p2.locator("#confirmPassword").fill("RinaPass2026");
    await p2.getByRole("button", { name: "Change password" }).click();
    await expect(p2.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    const nav = p2.getByRole("navigation", { name: "Main navigation" });
    await expect(nav.getByRole("link", { name: "Settings" })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: "User Account" })).toHaveCount(0);
    await expect(p2.getByText("Cash Transactions Today")).toHaveCount(0); // no accounting permission
    await p2.goto("/users");
    await expect(p2.getByRole("heading", { name: "Access denied" })).toBeVisible();
    await ctx.close();
  });

  test("role permission matrix can be edited", async ({ page }) => {
    await signIn(page, "superadmin", NEW_ADMIN_PASSWORD);
    await page.goto("/users/roles");
    await page.getByRole("row", { name: /Sales Representative/ }).getByRole("link", { name: "Edit" }).click();
    const box = page.getByLabel("Reports: View");
    await expect(box).not.toBeChecked();
    await box.check();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Role saved.")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Reports: View")).toBeChecked();
  });

  test("company profile and business settings save and are audited", async ({ page }) => {
    await signIn(page, "superadmin", NEW_ADMIN_PASSWORD);
    await page.goto("/settings");
    await page.getByLabel("Mobile number").fill("01700000000");
    await page.getByRole("button", { name: "Save profile" }).click();
    await expect(page.getByText("Company profile saved.")).toBeVisible();

    await page.goto("/settings/business");
    await expect(page.getByRole("switch", { name: /VAT enabled/ })).not.toBeChecked();
    await page.getByLabel("Maximum item discount (%)").fill("25");
    await page.getByRole("button", { name: /^Save/ }).click();
    await expect(page.getByText("Settings saved.")).toBeVisible();

    await page.goto("/settings/audit-logs");
    await expect(page.getByRole("table").getByText("UPDATE_SETTINGS").first()).toBeVisible();
    await page.goto("/settings/login-history");
    await expect(page.getByRole("table").getByText("Wrong password").first()).toBeVisible();
  });

  test("financial years and numbering pages work", async ({ page }) => {
    await signIn(page, "superadmin", NEW_ADMIN_PASSWORD);
    await page.goto("/settings/financial-years");
    await expect(page.getByRole("cell", { name: "FY 2026-27", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "New financial year" }).click();
    await page.getByLabel("Start date").fill("01-07-2027");
    await expect(page.getByLabel("Name")).toHaveValue("FY 2027-28");
    await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
    await expect(page.getByRole("cell", { name: "FY 2027-28", exact: true })).toBeVisible();
    await page.goto("/settings/numbering");
    await expect(page.getByText("INV-2627-000001")).toBeVisible();
  });

  test("backup can be created", async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page, "superadmin", NEW_ADMIN_PASSWORD);
    await page.goto("/settings/backup");
    await page.getByRole("button", { name: "Back up now" }).click();
    // Wait for the outcome either way, so a failure reports the server's message instead of a timeout.
    const outcome = page.getByRole("alert").or(page.getByText(/Backup dms-\d{8}-\d{6}\.tar created/)).first();
    await expect(outcome).toBeVisible({ timeout: 90_000 });
    await expect(outcome).toHaveText(/Backup dms-\d{8}-\d{6}\.tar created/);
    // The warning goes with the new backup; the note stays as long as no key is set.
    await expect(page.getByText(/There is no backup yet|The last backup is older than 26 hours/)).toHaveCount(0);
    await expect(page.getByText("Backups are not encrypted")).toBeVisible();
  });

  test("logout ends the session", async ({ page }) => {
    await signIn(page, "superadmin", NEW_ADMIN_PASSWORD);
    await page.getByRole("button", { name: "User menu" }).click();
    await page.getByRole("button", { name: "Logout" }).click();
    await expect(page).toHaveURL(/\/login/);
    await page.goto("/");
    await expect(page).toHaveURL(/\/login/);
  });
});
