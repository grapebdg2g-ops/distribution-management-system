import { test, expect } from "@playwright/test";
import { signIn } from "./session";

/**
 * Phase 5 Step 2: areas, rep profile, customer assignment and the SR self-service view. Runs after the phase
 * 1–4 specs: the customer "Rahman Store" exists (phase 3).
 */
const ADMIN = { username: "superadmin", password: "Admin@67890xyz" };
const NASIR = { username: "nasir", password: "NasirPass2026" };



async function pick(select: import("@playwright/test").Locator, text: RegExp) {
  await expect(select.locator("option").filter({ hasText: text })).toHaveCount(1);
  await select.selectOption((await select.locator("option").filter({ hasText: text }).getAttribute("value"))!);
}

test.describe.serial("Phase 5 SR management", () => {
  test("areas: a new area; the same name in another case is refused", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/sr");
    await page.getByRole("link", { name: "Areas", exact: true }).first().click();
    await expect(page).toHaveURL(/\/sr\/areas/);
    for (const [name, ok] of [["Dhaka North", true], ["dhaka  NORTH", false]] as const) {
      await page.getByRole("button", { name: "New area" }).click();
      const dlg = page.getByRole("dialog", { name: "New area" });
      await dlg.getByLabel("Area name").fill(name);
      await dlg.getByRole("button", { name: "Save" }).click();
      if (ok) await expect(dlg).toBeHidden();
      else { await expect(dlg.getByText(/already exists/).first()).toBeVisible(); await dlg.getByRole("button", { name: "Cancel" }).click(); }
    }
    await expect(page.getByRole("row", { name: /Dhaka North/ })).toHaveCount(1);
  });

  test("an SR with an area; a self-service login linked to it", async ({ page, browser }) => {
    await signIn(page, ADMIN);
    await page.goto("/sr");
    await page.getByRole("button", { name: "New SR / DSR" }).click();
    const dlg = page.getByRole("dialog", { name: "New SR / DSR" });
    await dlg.getByLabel("Name").fill("Nasir Uddin");
    await dlg.getByLabel("Type").selectOption("SR");
    await dlg.getByLabel("Mobile").fill("01911000444");
    await pick(dlg.getByLabel("Area"), /^Dhaka North$/);
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(dlg).toBeHidden();
    await expect(page.getByRole("row", { name: /Nasir Uddin/ })).toContainText("Dhaka North");

    // The rep's own login: an ordinary user with the Sales Representative role.
    await page.goto("/users");
    await page.getByRole("button", { name: "New user" }).click();
    const u = page.getByRole("dialog", { name: "Create user" });
    await u.getByLabel("Full name").fill("Nasir Uddin");
    await u.getByLabel("Username").fill(NASIR.username);
    await u.getByLabel("Mobile").fill("01911000444");
    await u.getByLabel("Role").selectOption({ label: "Sales Representative" });
    await u.getByLabel("Temporary password").fill("Temp123456");
    await u.getByRole("button", { name: "Create user" }).click();
    await expect(page.getByRole("cell", { name: "Nasir Uddin", exact: true })).toBeVisible();
    const ctx = await browser.newContext();
    const p2 = await ctx.newPage();
    await p2.goto("/login");
    await p2.getByLabel("Username or email").fill(NASIR.username);
    await p2.locator("#password").fill("Temp123456");
    await p2.getByRole("button", { name: "Sign in" }).click();
    await p2.locator("#currentPassword").fill("Temp123456");
    await p2.locator("#newPassword").fill(NASIR.password);
    await p2.locator("#confirmPassword").fill(NASIR.password);
    await p2.getByRole("button", { name: /Change password/ }).click();
    await expect(p2).not.toHaveURL(/change-password/);
    await ctx.close();

    await page.goto("/sr");
    await page.getByRole("link", { name: "Nasir Uddin", exact: true }).click();
    await page.getByRole("button", { name: "Link login" }).click();
    const link = page.getByRole("dialog", { name: "Self-service login for Nasir Uddin" });
    await pick(link.getByLabel("User account"), /\(nasir · /);
    await link.getByRole("button", { name: "Save" }).click();
    await expect(link).toBeHidden();
    await expect(page.getByRole("button", { name: "Change login" })).toBeVisible();
    await expect(page.getByText("nasir", { exact: true }).first()).toBeVisible();
  });

  test("assigning the customer needs a reason; the history keeps it", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/customers");
    await page.getByRole("link", { name: "Rahman Store" }).first().click();
    await page.getByRole("button", { name: "Assign SR / DSR" }).click();
    const dlg = page.getByRole("dialog", { name: "SR / DSR for Rahman Store" });
    await pick(dlg.getByLabel("SR / DSR"), /^Nasir Uddin/);
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(dlg.getByText(/Reason is required/).first()).toBeVisible();
    await dlg.getByLabel("Reason").fill("Dhaka North route");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(dlg).toBeHidden();
    await expect(page.getByRole("row", { name: /Nasir Uddin.*Dhaka North route/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Change SR / DSR" })).toBeVisible();
  });

  test("the SR self-service login sees only its own customers; office pages are refused", async ({ page }) => {
    await signIn(page, NASIR);
    const nav = page.getByRole("navigation", { name: "Main navigation" });
    await expect(nav.getByRole("link", { name: "Accounting", exact: true })).toHaveCount(0);
    await page.goto("/customers");
    await expect(page.getByRole("heading", { name: "My customers" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Rahman Store" })).toBeVisible();
    await expect(page.getByRole("cell", { name: /Walk-in Customer/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Export/ })).toHaveCount(0);
    for (const path of ["/sr/areas", "/stock", "/users"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: "Access denied" }), path).toBeVisible();
    }
    // An API outside the scope is refused even though the role would allow it.
    expect((await page.request.get("/api/v1/customers/export")).status()).toBe(403);
  });
});
