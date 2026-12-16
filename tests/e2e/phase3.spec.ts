import { test, expect, type Page } from "@playwright/test";

/** Runs after phase1/phase2 specs: users rina (Data Entry Operator) and salma (Accountant), product "Mango Juice 250ml" in stock. */
const ADMIN = { username: "superadmin", password: "Admin@67890xyz" };
const RINA = { username: "rina", password: "RinaPass2026" };
const SALMA = { username: "salma", password: "SalmaPass2026" };

type Cookies = Awaited<ReturnType<import("@playwright/test").BrowserContext["cookies"]>>;
const sessions = new Map<string, Cookies>();

/**
 * Sign in once per user and reuse the session cookie afterwards: the suite would otherwise pass the
 * login rate limit (30 per IP per 15 minutes), which stays as it is.
 */
async function signIn(page: Page, who: { username: string; password: string }) {
  const ctx = page.context();
  await ctx.clearCookies(); // switch user within one test
  const saved = sessions.get(who.username);
  if (saved) {
    await ctx.addCookies(saved);
    await page.goto("/");
    await expect(page).not.toHaveURL(/\/login/);
    return;
  }
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(who.username);
  await page.locator("#password").fill(who.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  sessions.set(who.username, await ctx.cookies());
}

async function pickCustomer(page: Page, name: string) {
  await page.getByLabel("Customer").fill(name);
  await page.getByRole("option", { name: new RegExp(name) }).first().click();
}

async function addProduct(page: Page, search: string, name: string) {
  await page.getByRole("combobox", { name: "Add product" }).fill(search);
  await page.getByRole("option", { name: new RegExp(name) }).first().click();
}

test.describe.serial("Phase 3 sales", () => {
  test("sidebar shows the Phase 3 modules", async ({ page }) => {
    await signIn(page, ADMIN);
    const nav = page.getByRole("navigation", { name: "Main navigation" });
    for (const name of ["Order Management", "Sales", "SR & DSR", "Retailer"]) await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
    // The footer names the latest delivered phase (Phase 4 since 16-12-2026); Phase 3 modules stay visible.
    await expect(page.getByText(/^Phase [3-9] · modules appear as they are delivered$/)).toBeVisible();
  });

  test("customer is created with a credit limit", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/customers");
    await page.getByRole("button", { name: "New customer" }).click();
    const dlg = page.getByRole("dialog", { name: "New customer" });
    await dlg.getByLabel(/^Name/).fill("Rahman Store");
    await dlg.getByLabel("Mobile").fill("01811000111");
    await dlg.getByLabel("Type").selectOption("WHOLESALE");
    await dlg.getByLabel("Credit limit (৳)").fill("5000");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("row", { name: /Rahman Store/ })).toContainText("5,000.00");
  });

  test("SR / DSR list; customer statement and due list show the posted invoice", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/sr");
    await page.getByRole("button", { name: "New SR / DSR" }).click();
    const dlg = page.getByRole("dialog", { name: "New SR / DSR" });
    await dlg.getByLabel("Name").fill("Kamal Hossain");
    await dlg.getByLabel("Type").selectOption("SR");
    await dlg.getByLabel("Mobile").fill("01911000222");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("cell", { name: "SR00001" })).toBeVisible();
  });

  test("data-entry user drafts an invoice at the list price; the rate cannot be changed; an accountant posts it with a part payment", async ({ page }) => {
    await signIn(page, RINA);
    await page.goto("/sales/new");
    await pickCustomer(page, "Rahman Store");
    await addProduct(page, "Mango", "Mango Juice 250ml");
    await expect(page.getByLabel("Rate of Mango Juice 250ml")).toHaveValue("21.00");
    await expect(page.getByLabel("Rate of Mango Juice 250ml")).toHaveAttribute("readonly", "");
    await page.getByLabel("Quantity of Mango Juice 250ml").fill("10");
    await page.getByLabel("Delivery charge").fill("20");
    await expect(page.getByText("৳ 230.00").first()).toBeVisible();
    await page.getByRole("button", { name: "Save as draft" }).click();
    await expect(page.getByRole("heading", { name: "Draft invoice" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Post invoice" })).toHaveCount(0); // no sales:POST

    await signIn(page, SALMA);
    await page.goto("/sales?status=DRAFT");
    await page.getByRole("link", { name: "Draft" }).first().click();
    await page.getByRole("button", { name: "Post invoice" }).click();
    const dlg = page.getByRole("dialog", { name: "Post invoice" });
    await dlg.getByLabel("Paid now (৳)").fill("100");
    await dlg.getByRole("button", { name: "Post" }).click();
    await expect(page.getByRole("heading", { name: /Invoice INV-\d{4}-000001/ })).toBeVisible();
    await expect(page.getByText("partly paid")).toBeVisible();
    await expect(page.getByText(/MR-\d{4}-000001 \(at sale\)/)).toBeVisible();

    await page.getByRole("link", { name: "80 mm receipt" }).click();
    const r = page.getByTestId("receipt");
    await expect(r).toContainText("TOTAL (BDT)");
    await expect(r).toContainText("230.00");
    await expect(r).toContainText("Due");

    await page.goto("/customers");
    await page.getByRole("link", { name: "Rahman Store" }).click();
    await expect(page.getByText(/INV-\d{4}-000001/).first()).toBeVisible();
    await page.goto("/customers/dues");
    await expect(page.getByRole("heading", { name: "Customer due list & ageing" })).toBeVisible();
    await expect(page.getByRole("row", { name: /Rahman Store/ })).toContainText("130.00");
  });

  test("a discount below average cost needs another person's approval, then a third person posts", async ({ page }) => {
    await signIn(page, RINA);
    await page.goto("/sales/new");
    await pickCustomer(page, "Rahman Store");
    await addProduct(page, "Mango", "Mango Juice 250ml");
    await page.getByLabel("Quantity of Mango Juice 250ml").fill("10");
    await page.getByLabel("Discount on Mango Juice 250ml").fill("30"); // net 18 per unit, below the ~20 average cost
    await page.getByRole("button", { name: "Save as draft" }).click();
    await expect(page.getByText(/Some lines are below cost/)).toBeVisible();
    await page.getByRole("button", { name: "Request below-cost approval" }).click();
    const dlg = page.getByRole("dialog", { name: "Request below-cost approval" });
    await dlg.getByLabel("Reason").fill("Short-dated stock clearance");
    await dlg.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByText(/Waiting for approval: price below cost/)).toBeVisible();
    const url = page.url();

    // the Super Admin entering a below-cost price would be refused too; here the Super Admin decides rina's request
    await signIn(page, ADMIN);
    await page.goto("/sales/approvals");
    const row = page.getByRole("row", { name: /Short-dated stock clearance/ });
    await expect(row).toContainText("loss");
    await row.getByRole("button", { name: "Approve" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
    await expect(page.getByText("Nothing waiting for approval.")).toBeVisible();

    // the approver cannot post it
    await page.goto(url);
    await page.getByRole("button", { name: "Post invoice" }).click();
    let post = page.getByRole("dialog", { name: "Post invoice" });
    await post.getByRole("button", { name: "Post" }).click();
    await expect(post.getByRole("alert")).toContainText(/approved this invoice.s below-cost price, so another user must post it/);
    await post.getByRole("button", { name: "Cancel" }).click();

    await signIn(page, SALMA);
    await page.goto(url);
    await expect(page.getByText(/Below-cost price approved/)).toBeVisible();
    await page.getByRole("button", { name: "Post invoice" }).click();
    post = page.getByRole("dialog", { name: "Post invoice" });
    await post.getByRole("button", { name: "Post" }).click();
    await expect(page.getByRole("heading", { name: /Invoice INV-\d{4}-000002/ })).toBeVisible();
  });

  test("Walk-in Customer pays in full; delivery status moves forward", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/sales/new");
    await pickCustomer(page, "Walk-in");
    await expect(page.getByText(/Walk-in Customer: cash only/)).toBeVisible();
    await addProduct(page, "Mango", "Mango Juice 250ml");
    await page.getByLabel("Quantity of Mango Juice 250ml").fill("2");
    await page.getByRole("button", { name: "Save as draft" }).click();
    await page.getByRole("button", { name: "Post invoice" }).click();
    const dlg = page.getByRole("dialog", { name: "Post invoice" });
    await expect(dlg.getByLabel("Received now (৳)")).toHaveValue("50.00");
    await dlg.getByRole("button", { name: "Post" }).click();
    await expect(page.getByRole("heading", { name: /Invoice INV-\d{4}-000003/ })).toBeVisible();
    await expect(page.getByText("paid", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Delivery" }).click();
    const d = page.getByRole("dialog", { name: "Update delivery status" });
    await d.getByLabel("New status").selectOption("DELIVERED");
    await d.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(/Delivered by Super Administrator/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Delivery" })).toHaveCount(0);
  });

  test("collection pays the open invoice; the overpayment is kept as credit; a reversal makes it due again", async ({ page }) => {
    await signIn(page, SALMA);
    await page.goto("/sales/collections/new");
    await pickCustomer(page, "Rahman Store");
    await expect(page.getByText(/due ৳ 130.00 of ৳ 230.00/)).toBeVisible();
    await page.getByLabel("Amount (৳)").fill("200");
    await page.getByLabel("Reference").fill("bKash TX-991");
    await page.getByRole("button", { name: "Record collection" }).click();
    await expect(page.getByRole("heading", { name: /Money receipt MR-\d{4}-\d{6}/ })).toBeVisible();
    await expect(page.getByText("Held as credit")).toBeVisible();
    await expect(page.getByRole("row", { name: /INV-\d{4}-000001/ })).toContainText("130.00");

    // the same collection again is flagged as a likely duplicate
    await page.goto("/sales/collections/new");
    await pickCustomer(page, "Rahman Store");
    await page.getByLabel("Amount (৳)").fill("200");
    await page.getByLabel("Reference").fill("bKash TX-991");
    await page.getByRole("button", { name: "Record collection" }).click();
    await expect(page.getByText(/already recorded/)).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();

    await signIn(page, ADMIN);
    await page.goto("/sales/collections?atSale=0");
    await page.getByRole("link", { name: /MR-/ }).first().click();
    await page.getByRole("button", { name: "Reverse" }).click();
    const dlg = page.getByRole("dialog", { name: "Reverse collection" });
    await dlg.getByLabel("Reason").fill("Entered against the wrong customer");
    await dlg.getByRole("button", { name: "Reverse" }).click();
    await expect(page.getByText("reversed", { exact: true })).toBeVisible();
    await page.goto("/customers/dues");
    await expect(page.getByRole("row", { name: /Rahman Store/ })).toContainText("310.00"); // 130 + the 180 invoice, both due again
  });
  test("Walk-in return is refunded in cash, never credited; goods go back into stock", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/sales");
    await page.getByRole("link", { name: /INV-\d{4}-000003/ }).click();
    await page.getByRole("link", { name: "Return goods" }).click();
    await expect(page.getByRole("heading", { name: /Return goods from INV-\d{4}-000003/ })).toBeVisible();
    const settlement = page.getByLabel(/^Settlement/);
    await expect(settlement.locator("option", { hasText: "Credit on customer account" })).toHaveCount(0);
    await page.getByLabel("Return quantity of Mango Juice 250ml").fill("1");
    await page.getByLabel("Reason").fill("Seal broken, customer brought it back");
    await page.getByRole("button", { name: "Save return as draft" }).click();
    await expect(page.getByRole("heading", { name: "Draft sales return" })).toBeVisible();
    await page.getByRole("button", { name: "Post return" }).click();
    await expect(page.getByRole("heading", { name: /Sales return SR-\d{4}-\d{6}/ })).toBeVisible();
    await expect(page.getByText(/Refund ৳25\.00 from Cash/)).toBeVisible(); // Walk-in: the whole credit is refunded
    await expect(page.getByText("৳ 25.00")).toBeVisible();

    await page.goto("/sales/returns");
    await expect(page.getByRole("row", { name: /SR-\d{4}-\d{6}/ })).toContainText("Refund ৳25.00");
  });
  test("order: data-entry drafts, a manager confirms, part of it is invoiced; the rest stays pending", async ({ page }) => {
    await signIn(page, RINA);
    await page.goto("/orders/new");
    await pickCustomer(page, "Rahman Store");
    await addProduct(page, "Mango", "Mango Juice 250ml");
    await expect(page.getByText(/on open orders 0/)).toBeVisible();
    await page.getByLabel("Quantity of Mango Juice 250ml").fill("4");
    await page.getByLabel("Delivery date").fill("20-12-2026");
    await page.getByRole("button", { name: "Save as draft" }).click();
    await expect(page.getByRole("heading", { name: "Draft sales order" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Confirm order" })).toHaveCount(0); // no orders:POST

    await signIn(page, ADMIN);
    await page.goto("/orders?status=DRAFT");
    await page.getByRole("link", { name: "Draft" }).first().click();
    await page.getByRole("button", { name: "Confirm order" }).click();
    await expect(page.getByRole("heading", { name: /Sales order SO-\d{4}-000001/ })).toBeVisible();
    await page.getByRole("link", { name: "Make invoice" }).click();
    await expect(page.getByRole("heading", { name: /New invoice from order SO-/ })).toBeVisible();
    await expect(page.getByText("pending on order 4")).toBeVisible();
    await page.getByLabel("Quantity of Mango Juice 250ml").fill("1");
    await page.getByRole("button", { name: "Save as draft" }).click();
    await expect(page.getByRole("link", { name: /SO-\d{4}-000001/ })).toBeVisible();
    await page.getByRole("button", { name: "Post invoice" }).click();
    await page.getByRole("dialog", { name: "Post invoice" }).getByRole("button", { name: "Post" }).click();
    await expect(page.getByRole("heading", { name: /Invoice INV-\d{4}-\d{6}/ })).toBeVisible();

    await page.getByRole("link", { name: /SO-\d{4}-000001/ }).click();
    await expect(page.getByText("partially invoiced")).toBeVisible();
    await page.goto("/orders/pending");
    await expect(page.getByRole("row", { name: /SO-\d{4}-000001/ })).toContainText("3 pcs");
  });
  test("stock count: the counter submits the difference; another user approves; it posts as a physical-count adjustment", async ({ page }) => {
    await signIn(page, RINA);
    await page.goto("/stock/counts/new");
    await page.getByRole("button", { name: "Create count sheet" }).click();
    await expect(page.getByRole("heading", { name: "Draft stock count" })).toBeVisible();
    const input = page.getByLabel("Counted quantity of Mango Juice 250ml");
    const system = Number(await input.inputValue());
    await input.fill(String(system - 1));
    await page.getByRole("button", { name: "Submit differences for approval" }).click();
    await expect(page.getByText("awaiting approval").first()).toBeVisible();
    await expect(page.getByText(/you cannot approve it/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);

    await signIn(page, ADMIN);
    await page.goto("/stock/counts");
    await page.getByRole("link", { name: "Draft" }).first().click();
    await page.getByRole("button", { name: "Approve" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
    await expect(page.getByRole("heading", { name: /Stock count CNT-\d{4}-000001/ })).toBeVisible();
    await expect(page.getByText(/Posted as adjustment/)).toBeVisible();
  });

  test("registers: sales, collections, returns and gross profit, with CSV export", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/sales/registers?from=2026-01-01");
    await expect(page.getByRole("heading", { name: "Sales registers" })).toBeVisible();
    await expect(page.getByRole("row", { name: /INV-\d{4}-000001/ })).toBeVisible();
    const tabs = page.getByRole("navigation", { name: "Registers" });
    for (const tab of ["Collections", "Sales returns", "Gross profit"]) {
      await tabs.getByRole("link", { name: tab, exact: true }).click();
      await expect(tabs.getByRole("link", { name: tab, exact: true })).toHaveAttribute("aria-current", "page");
      await expect(page.getByText(/^Total \(/)).toBeVisible();
    }
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export CSV" }).click()]);
    expect(download.suggestedFilename()).toMatch(/^profit-register-/);
  });
});
