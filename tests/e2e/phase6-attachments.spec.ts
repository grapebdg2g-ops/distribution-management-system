import { signIn } from "./session";
import { expect, test } from "./test";
import { PDF, PNG } from "../files";

/** Phase 6 Step 4 in the browser: a file on a draft, posted, and the payments list. Runs before the page walk of Step 3. */
const ADMIN = { username: "superadmin", password: "Admin@67890xyz" };
const pdf = (name: string) => ({ name, mimeType: "application/pdf", buffer: PDF });

test("a draft voucher: attach, download, remove; after posting a file can be added but not removed", async ({ page }) => {
  await signIn(page, ADMIN);
  const id = await page.evaluate(async () => {
    const csrf = decodeURIComponent(document.cookie.match(/(?:^|;\s*)dms_csrf=([^;]+)/)?.[1] ?? "");
    const all = ((await (await fetch("/api/v1/accounts")).json()).data as { id: string; type: string; isGroup: boolean; systemKey: string | null }[]).filter((x) => x.type === "EXPENSE" && !x.isGroup && !x.systemKey);
    const r = await fetch("/api/v1/vouchers", { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": csrf },
      body: JSON.stringify({ type: "JOURNAL", date: new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date()), narration: "With papers", lines: [{ accountId: all[0].id, debit: "5" }, { accountId: all[1].id, credit: "5" }] }) });
    return (await r.json()).data.id as string;
  });
  await page.goto(`/accounting/vouchers/${id}`);
  await expect(page.getByText("No files.")).toBeVisible();
  const input = page.getByLabel("File to attach");

  await input.setInputFiles({ name: "page.pdf", mimeType: "application/pdf", buffer: Buffer.from("<html></html>") });
  await expect(page.getByText("Only PDF, JPEG, PNG or WebP files are allowed")).toBeVisible();
  await input.setInputFiles({ name: "big.pdf", mimeType: "application/pdf", buffer: Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]) });
  await expect(page.getByText("big.pdf is larger than 5 MB.")).toBeVisible();

  await input.setInputFiles(pdf("চালান.pdf"));
  const link = page.getByRole("link", { name: "চালান.pdf" });
  await expect(link).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toBe("চালান.pdf");

  await input.setInputFiles({ name: "wrong.png", mimeType: "image/png", buffer: PNG });
  await page.getByRole("button", { name: "Remove wrong.png" }).click();
  await page.getByRole("button", { name: "Remove file" }).click();
  await expect(page.getByRole("link", { name: "wrong.png" })).toHaveCount(0);

  await page.getByRole("button", { name: /Post/ }).first().click();
  const confirm = page.getByRole("dialog").getByRole("button", { name: /Post/ });
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  await expect(page.getByText("A file cannot be removed once added.")).toBeVisible();
  await input.setInputFiles(pdf("later.pdf"));
  await expect(page.getByRole("link", { name: "later.pdf" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(0);
  await page.screenshot({ path: "test-results/attachments.png", fullPage: true });
});

test("a supplier payment: files from the list", async ({ page }) => {
  await signIn(page, ADMIN);
  await page.goto("/purchases/payments");
  await page.getByRole("button", { name: /^Files of payment .*: 0$/ }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("File to attach").setInputFiles(pdf("receipt.pdf"));
  await expect(dialog.getByRole("link", { name: "receipt.pdf" })).toBeVisible();
  await page.screenshot({ path: "test-results/attachments-dialog.png" });
  await dialog.getByRole("button", { name: "Close" }).last().click();
  await expect(page.getByRole("button", { name: /^Files of payment .*: 1$/ })).toBeVisible();
});

test("a backup made now says that it holds the files", async ({ page }) => {
  await signIn(page, ADMIN);
  await page.goto("/settings/backup");
  await page.getByRole("button", { name: "Back up now" }).click();
  await expect(page.getByText(/created \(.*database and [2-9]\d* file\(s\)\)/)).toBeVisible({ timeout: 30_000 });
});
