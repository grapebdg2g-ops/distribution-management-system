import { test, expect, type Page } from "@playwright/test";

/**
 * Phase 4 accounting. Runs after the phase 1–3 specs: salma (Accountant) and rina (Data Entry
 * Operator) exist, and Cash in Hand holds money from the opening import and sales.
 */
const ADMIN = { username: "superadmin", password: "Admin@67890xyz" };
const SALMA = { username: "salma", password: "SalmaPass2026" };
const RINA = { username: "rina", password: "RinaPass2026" };

type Cookies = Awaited<ReturnType<import("@playwright/test").BrowserContext["cookies"]>>;
const sessions = new Map<string, Cookies>();

/** Sign in once per user and reuse the session cookie (the login rate limit stays as it is). */
async function signIn(page: Page, who: { username: string; password: string }) {
  const ctx = page.context();
  await ctx.clearCookies();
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

async function lineSet(page: Page, n: number, account: RegExp, side: "debit" | "credit", amount: string) {
  const select = page.getByLabel(`Line ${n} account`);
  const value = await select.locator("option").filter({ hasText: account }).first().getAttribute("value");
  await select.selectOption(value!);
  await page.getByLabel(`Line ${n} ${side}`).fill(amount);
}

test.describe.serial("Phase 4 accounting", () => {
  test("sidebar shows Accounting; the data-entry user does not see it", async ({ page }) => {
    await signIn(page, ADMIN);
    const nav = page.getByRole("navigation", { name: "Main navigation" });
    await expect(nav.getByRole("link", { name: "Accounting", exact: true })).toBeVisible();
    await expect(page.getByText("Phase 4 · modules appear as they are delivered")).toBeVisible();
    await signIn(page, RINA);
    await expect(page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Accounting", exact: true })).toHaveCount(0);
  });

  test("chart of accounts: new expense account; system accounts are protected", async ({ page }) => {
    await signIn(page, SALMA);
    await page.goto("/accounting/chart-of-accounts");
    await expect(page.getByRole("row", { name: /^1110 Cash in Hand system money/ })).toBeVisible();
    await page.getByRole("button", { name: "New account" }).click();
    const dlg = page.getByRole("dialog", { name: "New account" });
    const group = dlg.getByRole("combobox", { name: /^Group/ });
    await group.selectOption((await group.locator("option").filter({ hasText: /^6000 / }).first().getAttribute("value"))!);
    await dlg.getByLabel("Code").fill("6150");
    await dlg.getByRole("textbox", { name: "Name", exact: true }).fill("Generator Fuel");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(dlg).toBeHidden();
    await expect(page.getByRole("row", { name: /^6150 Generator Fuel/ })).toBeVisible();
    // System account: only the name can be edited.
    await page.getByRole("button", { name: "Edit 1110 Cash in Hand" }).click();
    const edit = page.getByRole("dialog", { name: /Cash in Hand/ });
    await expect(edit.getByLabel("Code")).toHaveCount(0);
    await edit.getByRole("button", { name: "Cancel" }).click();
  });

  test("money accounts: petty cash becomes 1115 next to Cash in Hand; a bank account number is masked", async ({ page }) => {
    await signIn(page, SALMA);
    await page.goto("/accounting/money-accounts");
    await page.getByRole("button", { name: "New money account" }).click();
    let dlg = page.getByRole("dialog", { name: "New money account" });
    await dlg.getByRole("textbox", { name: "Name", exact: true }).fill("Petty Cash");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(dlg).toBeHidden();
    await expect(page.getByRole("row", { name: /Petty Cash/ })).toContainText("1115");
    await page.getByRole("button", { name: "New money account" }).click();
    dlg = page.getByRole("dialog", { name: "New money account" });
    await dlg.getByLabel("Kind").selectOption("BANK");
    await dlg.getByRole("textbox", { name: "Name", exact: true }).fill("Demo Bank Current");
    await dlg.getByLabel("Bank name").fill("Demo Bank");
    await dlg.getByLabel("Account / wallet number").fill("0000111122223333");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(dlg).toBeHidden();
    const row = page.getByRole("row", { name: /Demo Bank Current/ });
    await expect(row).toContainText("1121");
    await expect(row).toContainText("••••3333");
    await expect(row).not.toContainText("0000111122223333");
  });

  test("expense posts when saved, with an EX number; reversing it needs a reason", async ({ page }) => {
    await signIn(page, SALMA);
    await page.goto("/accounting/expenses");
    await page.getByRole("button", { name: "New expense" }).click();
    const dlg = page.getByRole("dialog", { name: "New expense" });
    await dlg.getByLabel("Amount (৳)").fill("250");
    const cat = dlg.getByLabel("Category");
    await cat.selectOption({ index: 1 });
    await dlg.getByLabel("Description").fill("Tea and snacks");
    await dlg.getByRole("button", { name: "Save and post" }).click();
    await expect(page).toHaveURL(/\/accounting\/expenses\/.+/);
    await expect(page.getByRole("heading", { name: /^Expense EX-\d{4}-\d{6}$/ })).toBeVisible();
    await expect(page.getByText("৳ 250.00").first()).toBeVisible();
    await page.getByRole("button", { name: "Reverse" }).click();
    const rev = page.getByRole("dialog", { name: /^Reverse EX-/ });
    await rev.getByRole("button", { name: "Reverse" }).click();
    await expect(rev.getByText(/Reason/).first()).toBeVisible();
    await rev.getByLabel("Reason").fill("Recorded twice");
    await rev.getByRole("button", { name: "Reverse" }).click();
    await expect(rev).toBeHidden();
    await expect(page.getByText("reversed", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Recorded twice")).toBeVisible();
  });

  test("receipt voucher: draft, balanced, posted with an RV number", async ({ page }) => {
    await signIn(page, SALMA);
    await page.goto("/accounting/vouchers/new?type=RECEIPT");
    await page.getByLabel("Narration").fill("Scrap cartons sold");
    await lineSet(page, 1, /Cash in Hand/, "debit", "800");
    await lineSet(page, 2, /Other Income/, "credit", "700");
    await expect(page.getByText(/Difference: ৳ 100.00/)).toBeVisible();
    await page.getByLabel("Line 2 credit").fill("800");
    await expect(page.getByText("Balanced", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page).toHaveURL(/\/accounting\/vouchers\/(?!new)[^/?]+$/);
    await expect(page.getByText("draft", { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "Post" }).click();
    await page.getByRole("dialog", { name: "Post voucher" }).getByRole("button", { name: "Post" }).click();
    await expect(page.getByRole("heading", { name: /^Receipt voucher RV-\d{4}-\d{6}$/ })).toBeVisible();
    await expect(page.getByRole("link", { name: "Edit" })).toHaveCount(0);
  });

  test("a journal voucher above ৳50,000 waits for another user's approval, then posts", async ({ page }) => {
    await signIn(page, SALMA);
    await page.goto("/accounting/vouchers/new?type=JOURNAL");
    await page.getByLabel("Narration").fill("Generator fuel accrual");
    await lineSet(page, 1, /Generator Fuel/, "debit", "60000");
    await lineSet(page, 2, /^3100 /, "credit", "60000");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page).toHaveURL(/\/accounting\/vouchers\/(?!new)[^/?]+$/);
    const url = page.url();
    await page.getByRole("button", { name: "Submit for approval" }).click();
    const dlg = page.getByRole("dialog", { name: "Submit for approval" });
    await dlg.getByRole("button", { name: "Submit" }).click();
    await expect(dlg).toBeHidden();
    await expect(page.getByText("waiting for approval", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/Waiting for approval \(posting\), requested by Salma/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Edit" })).toHaveCount(0);

    // The maker cannot decide their own request.
    await page.goto("/accounting/approvals");
    await expect(page.getByText("Your request: another user must decide")).toBeVisible();

    await signIn(page, ADMIN);
    await page.goto("/accounting/approvals");
    const row = page.getByRole("row", { name: /Generator fuel accrual/ });
    await row.getByRole("button", { name: "Approve" }).click();
    await page.getByRole("dialog", { name: /Approve/ }).getByRole("button", { name: "Approve" }).click();
    await expect(row).toBeHidden();
    await page.goto(url);
    await expect(page.getByRole("heading", { name: /^Journal voucher JV-\d{4}-\d{6}$/ })).toBeVisible();
    await expect(page.getByText("Approval trail")).toBeVisible();
  });
  test("statements: trial balance agrees, ledger drills down, CSV exports", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/accounting/statements");
    await page.getByRole("link", { name: /Trial Balance/ }).first().click();
    await expect(page.getByRole("heading", { name: "Trial Balance", exact: true })).toBeVisible();
    const total = page.getByRole("row", { name: /^Total/ });
    const cells = total.getByRole("cell");
    await expect(cells.nth(1)).toHaveText(await cells.nth(2).innerText());
    await expect(page.getByText("Debits and credits do not agree")).toHaveCount(0);

    await page.getByRole("link", { name: "Cash in Hand", exact: true }).click();
    await expect(page.getByRole("heading", { name: "General Ledger", exact: true })).toBeVisible();
    await expect(page.getByText("Closing balance")).toBeVisible();

    await page.goto("/accounting/statements/profit-loss");
    await expect(page.getByRole("cell", { name: /^Net (profit|loss)$/ })).toBeVisible();
    await page.goto("/accounting/statements/balance-sheet");
    await expect(page.getByText("Assets do not equal")).toHaveCount(0);
    await page.goto("/accounting/statements/cash-flow");
    await expect(page.getByText("does not reconcile")).toHaveCount(0);

    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Export CSV" }).click();
    expect((await download).suggestedFilename()).toMatch(/\.csv$/);
  });
  test("opening balances review shows the entries and the verification checks", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto("/accounting/opening-balances");
    await expect(page.getByRole("heading", { name: "Opening balances", exact: true })).toBeVisible();
    await expect(page.getByText("Nothing waiting for a decision")).toBeVisible();
    await expect(page.getByText("Totals by category")).toBeVisible();
    await expect(page.getByRole("cell", { name: "Opening stock" }).first()).toBeVisible();
  });
  test("period lock by the accountant; unlock needs a second Admin, never the requester", async ({ page, browser }) => {
    // A second Admin (the Super Admin cannot approve their own unlock request).
    await signIn(page, ADMIN);
    await page.goto("/users");
    await page.getByRole("button", { name: "New user" }).click();
    const udlg = page.getByRole("dialog", { name: "Create user" });
    await udlg.getByLabel("Full name").fill("Karim Admin");
    await udlg.getByLabel("Username").fill("karim");
    await udlg.getByLabel("Mobile").fill("01812345690");
    await udlg.getByLabel("Role").selectOption({ label: "Admin" });
    await udlg.getByLabel("Temporary password").fill("Temp123456");
    await udlg.getByRole("button", { name: "Create user" }).click();
    await expect(page.getByRole("cell", { name: "Karim Admin", exact: true })).toBeVisible();

    // The accountant locks the current year through its first day.
    await signIn(page, SALMA);
    await page.goto("/settings/financial-years");
    const row = page.getByRole("row").filter({ has: page.getByText("current", { exact: true }) });
    const start = (await row.getByRole("cell").nth(1).innerText()).trim();
    await row.getByRole("button", { name: "Lock", exact: true }).click();
    const ldlg = page.getByRole("dialog", { name: /^Lock / });
    await ldlg.getByRole("textbox", { name: "Lock through" }).fill(start);
    await ldlg.getByRole("button", { name: "Lock", exact: true }).click();
    await expect(ldlg).toBeHidden();
    await expect(row.getByText("locked", { exact: true })).toBeVisible();
    await expect(row.getByRole("cell", { name: new RegExp(`^${start}`) }).last()).toBeVisible();
    await expect(row.getByRole("button", { name: "Request unlock" })).toHaveCount(0); // Admins only

    // The Super Admin asks to remove the lock; they cannot decide it themselves.
    await signIn(page, ADMIN);
    await page.goto("/settings/financial-years");
    await row.getByRole("button", { name: "Request unlock" }).click();
    const udlg2 = page.getByRole("dialog", { name: /^Request unlock/ });
    await udlg2.getByLabel("Reason").fill("Supplier bill dated on the first day arrived late");
    await udlg2.getByRole("button", { name: "Send for approval" }).click();
    await expect(udlg2).toBeHidden();
    await expect(row.getByText(/Unlock request by .* waiting for approval/)).toBeVisible();
    await page.goto("/accounting/approvals");
    const req = page.getByRole("row", { name: /Unlock .*Supplier bill dated on the first day/ });
    await expect(req.getByText("Your request: another user must decide")).toBeVisible();

    // The second Admin approves: the lock is gone.
    const karim = await (await browser.newContext()).newPage();
    await karim.goto("/login");
    await karim.getByLabel("Username or email").fill("karim");
    await karim.locator("#password").fill("Temp123456");
    await karim.getByRole("button", { name: "Sign in" }).click();
    await karim.locator("#currentPassword").fill("Temp123456");
    await karim.locator("#newPassword").fill("KarimPass2026");
    await karim.locator("#confirmPassword").fill("KarimPass2026");
    await karim.getByRole("button", { name: "Change password" }).click();
    await expect(karim.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    await karim.goto("/accounting/approvals");
    const kreq = karim.getByRole("row", { name: /Unlock .*Supplier bill dated on the first day/ });
    await kreq.getByRole("button", { name: "Approve" }).click();
    await karim.getByRole("dialog", { name: /Approve/ }).getByRole("button", { name: "Approve" }).click();
    await expect(kreq).toBeHidden();
    await page.goto("/settings/financial-years");
    await expect(row.getByText("open", { exact: true })).toBeVisible();
  });
  test("dashboard: accounting widgets for the accountant, none for the data-entry user (page and API)", async ({ page }) => {
    await signIn(page, SALMA);
    await page.goto("/");
    await expect(page.getByText("Expenses Today", { exact: true })).toBeVisible();
    const pl = page.getByRole("region", { name: "Profit & Loss — this month" });
    await expect(pl.getByText(/^Net (profit|loss)$/)).toBeVisible();
    await expect(pl.getByRole("link", { name: "full statement" })).toHaveAttribute("href", /\/accounting\/statements\/profit-loss\?from=\d{4}-\d{2}-01&to=/);
    const approvals = page.getByRole("region", { name: "Pending accounting approvals" });
    await expect(approvals).toBeVisible();
    await approvals.getByRole("link", { name: "open approvals" }).click();
    await expect(page).toHaveURL(/\/accounting\/approvals/);

    await signIn(page, RINA);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    for (const t of ["Expenses Today", "Cash Transactions Today", "Overall Balance"]) await expect(page.getByText(t, { exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Pending accounting approvals" })).toHaveCount(0);
    const res = await page.request.get("/api/v1/dashboard");
    expect(res.status()).toBe(200);
    const { data } = await res.json();
    for (const k of ["cashToday", "overall", "accountBalances", "recentTransactions", "expensesToday", "profitMonthToDate", "pendingApprovals"]) expect(data[k], k).toBeNull();
  });
});
