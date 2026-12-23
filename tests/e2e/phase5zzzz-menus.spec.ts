import { test, expect } from "@playwright/test";
import { signIn } from "./session";

/**
 * Phase 5 Step 9b (docs/PHASE5_STEP9_PLAN.md §5, §6): every menu item of every default role opens by clicking it, and the
 * dashboard's SR & DSR section. Runs last: the users come from the earlier specs.
 */
const USERS = [
  { role: "Super Admin", username: "superadmin", password: "Admin@67890xyz", sees: ["Staff", "Reports", "SMS & Email"] },
  { role: "Admin", username: "karim", password: "KarimPass2026", sees: ["Staff", "Reports", "SMS & Email"] },
  { role: "Accountant", username: "salma", password: "SalmaPass2026", sees: ["Staff", "Reports"] },
  { role: "Manager", username: "mona", password: "MonaPass2026", sees: ["Staff", "Reports", "SMS & Email"] },
  { role: "Sales Manager", username: "sabbir", password: "SabbirPass2026", sees: ["Reports", "SMS & Email"] },
  { role: "Data Entry", username: "rina", password: "RinaPass2026", sees: [] },
  { role: "SR self-service", username: "nasir", password: "NasirPass2026", sees: [] },
];

test.describe("Phase 5 Step 9: menus and dashboard", () => {
  for (const u of USERS) {
    test(`N1: every menu item opens for ${u.role}`, async ({ page }) => {
      test.setTimeout(120_000);
      const failed: string[] = [];
      page.on("response", (r) => { if (r.status() >= 400) failed.push(`${r.status()} ${r.url()}`); });
      page.on("pageerror", (e) => failed.push(`script error on ${page.url()}: ${e.message}`));
      await signIn(page, u);
      await page.goto("/");
      const nav = page.getByRole("navigation", { name: "Main navigation" });
      const top = nav.locator("ul:not(ul ul) > li > a");
      const labels = (await top.allInnerTexts()).map((x) => x.trim());
      expect(labels.filter((l) => ["Staff", "Reports", "SMS & Email"].includes(l))).toEqual(u.sees);
      let opened = 0;
      const open = async (link: import("@playwright/test").Locator) => {
        const href = (await link.getAttribute("href"))!;
        await link.click();
        await expect(page, href).toHaveURL((url) => url.pathname === href);
        await expect(page.locator("main h1").first(), href).toBeVisible();
        await expect(link, href).toHaveClass(/bg-white/); // this page is rendered, not the one before it
        await expect(page.getByRole("heading", { name: /Access denied|not found/i }), href).toHaveCount(0);
        opened += 1;
      };
      for (let i = 0; i < labels.length; i += 1) {
        await open(top.nth(i));
        const children = nav.locator("ul ul a");
        for (let c = 0, n = await children.count(); c < n; c += 1) await open(children.nth(c));
      }
      expect(opened).toBeGreaterThanOrEqual(labels.length);
      expect(failed).toEqual([]);
    });
  }

  test("N2: SR & DSR section for the office; own figures for the SR; none for Data Entry", async ({ page }) => {
    await signIn(page, USERS[2]);
    await page.goto("/");
    const box = page.getByRole("region", { name: "SR & DSR — this month" });
    for (const t of ["Field cash not yet deposited", "Field collections waiting to be posted", "Commission payable", "Sales target achieved", "Collection target achieved"]) await expect(box.getByText(t, { exact: true })).toBeVisible();
    await expect(page.getByText("Against the same days last month")).toBeVisible();
    await page.screenshot({ path: "test-results/dashboard-sr.png", fullPage: true });
    await box.getByRole("link", { name: "Targets" }).click();
    await expect(page).toHaveURL(/\/sr\/targets$/);

    await signIn(page, USERS[6]);
    await page.goto("/");
    const mine = page.getByRole("region", { name: /^My field cash, commission and targets/ });
    await expect(mine.getByText("Commission payable", { exact: true })).toBeVisible();
    await expect(mine.getByText("Field collections waiting to be posted")).toHaveCount(0);
    await page.screenshot({ path: "test-results/dashboard-sr-self.png", fullPage: true });

    await signIn(page, USERS[5]);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    await expect(box).toHaveCount(0);
  });
});
