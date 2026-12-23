import { signIn } from "./session";
import { expect, test } from "./test";
import { cell, HEAD, workbook } from "../files";

/** Phase 6 Step 7: Excel files are read in a thread of their own; here in the production build. */
const xlsx = (name: string, rows: string) => ({ name, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: workbook(HEAD + rows) });

test("an Excel file is previewed; one that would fill the server's memory is refused while others go on working", async ({ page, request }) => {
  await signIn(page, { username: "superadmin", password: "Admin@67890xyz" });
  await page.goto("/products/import");
  await page.getByLabel("What are you importing?").selectOption("PRODUCT_CATEGORIES");
  await page.getByLabel(/^File/).setInputFiles(xlsx("far.xlsx", `<row r="1048576">${cell("XFD1048576", "x")}</row>`));
  await page.getByRole("button", { name: "Check file" }).click();
  const start = Date.now();
  expect((await request.get("/api/v1/health")).status()).toBe(200);
  expect(Date.now() - start).toBeLessThan(2000);
  await expect(page.getByText(/too large once it is opened/).first()).toBeVisible({ timeout: 30_000 });

  await page.getByLabel(/^File/).setInputFiles(xlsx("ok.xlsx", `<row r="2">${cell("A2", "Read in a thread")}</row>`));
  await page.getByRole("button", { name: "Check file" }).click();
  await expect(page.getByText("ready to import")).toBeVisible();
  await expect(page.getByRole("cell", { name: "Read in a thread" })).toBeVisible();
});
