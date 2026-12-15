import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { cancelImport, commitImport, errorReport, getImport, submitImport, templateCsv, uploadImport } from "@/server/modules/imports/service";
import { decide } from "@/server/modules/approvals/decide";
import { supplierBalances } from "@/server/modules/suppliers/service";
import { systemAccount } from "@/server/posting/accounts";
import { accountBalance } from "@/server/posting/ledger";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, makeProduct, meta, superAdmin, userWithRole } from "../helpers";
import type { AuthContext } from "@/server/auth/session";

let auth: AuthContext;
beforeEach(async () => {
  await freshDb();
  auth = (await superAdmin()).auth;
});

const csv = (...lines: string[]) => Buffer.from(lines.join("\n"), "utf8");
const up = (type: string, buf: Buffer, fileName = "data.csv", date?: string) => uploadImport(auth, { type, fileName, buf, date }, meta);
const bal = async (key: string) => (await accountBalance(prisma, (await systemAccount(prisma, key as never)).id)).toFixed(2);
/** Opening imports post only when a second person approves them (owner's decision, 15-12-2026). */
const approveImport = async (jobId: string) => {
  await submitImport(auth, jobId, meta);
  const req = await prisma.approvalRequest.findFirstOrThrow({ where: { entity: "ImportJob", entityId: jobId, status: "PENDING" } });
  const accountant = (await userWithRole("ACCOUNTANT")).auth;
  return decide(accountant, req.id, "APPROVED", null, meta) as Promise<Record<string, unknown>>;
};
const ledgersOk = async () => expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);

describe("file handling", () => {
  it("reads .xlsx: parents created earlier in the file, blank rows skipped", async () => {
    const job = await up("PRODUCT_CATEGORIES", readFileSync("tests/fixtures/categories.xlsx"), "categories.xlsx");
    expect(job).toMatchObject({ status: "VALIDATED", totalRows: 4, validRows: 4 });
    await commitImport(auth, job.id, meta);
    const juice = await prisma.productCategory.findFirstOrThrow({ where: { name: "Juice" }, include: { parent: true } });
    expect(juice.parent?.name).toBe("Beverages");
  });

  it("rejects bad files and missing columns with clear messages", async () => {
    await expect(up("PRODUCTS", Buffer.from(""))).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(up("PRODUCTS", csv("a,b"), "x.txt")).rejects.toMatchObject({ message: "Upload an .xlsx or .csv file" });
    await expect(up("PRODUCTS", csv("Name,Category", "Juice,Beverages"))).rejects.toMatchObject({ message: expect.stringContaining("Missing required column(s): Unit, Purchase Price") });
    await expect(up("PRODUCTS", Buffer.from("not a zip"), "x.xlsx")).rejects.toMatchObject({ message: "This is not a valid .xlsx file" });
    await expect(up("OPENING_STOCK", csv("Product Code,Quantity,Unit Cost", "P1,1,1"))).rejects.toMatchObject({ message: "Choose the opening date" });
  });

  it("templates carry the exact headers and the error report neutralises formulas", async () => {
    expect(templateCsv("SUPPLIERS").csv).toContain("Code,Company Name,Contact Person,Mobile,Email,Address");
    const job = await up("SUPPLIERS", csv("Company Name,Mobile", "=HYPERLINK(\"x\"),123"));
    const rep = await errorReport(job.id);
    expect(rep.csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(rep.csv).toContain("Mobile: Enter a valid Bangladeshi mobile number");
  });
});

describe("master data imports", () => {
  it("products: validates, detects duplicates in the file and the database, creates brands and codes", async () => {
    await prisma.productCategory.create({ data: { name: "Beverages", children: { create: { name: "Juice" } } } });
    const existing = await makeProduct({ name: "Old" });
    await prisma.product.update({ where: { id: existing.id }, data: { sku: "TAKEN" } });
    const job = await up("PRODUCTS", csv(
      "Name,Category,Subcategory,Brand,Unit,SKU,Purchase Price,Wholesale Price,Retail Price,Min Stock",
      "Mango Juice,Beverages,Juice,Pran,pcs,MJ-1,18.5,21,25,24",
      "Orange Juice,Beverages,Juice,Pran,Piece,MJ-1,18.5,21,25,0",   // duplicate SKU in file
      "Lychee,Beverages,,Akij,pcs,TAKEN,10,12,14,",                   // SKU already in DB
      "Rice,Grocery,,,kg,,50,55,60,",                                 // unknown category
      "Water,Beverages,,,pcs,,abc,5,6,1.5",                           // bad price + fractional pieces
    ));
    expect(job).toMatchObject({ totalRows: 5, validRows: 1, duplicateRows: 2, errorRows: 2 });
    const preview = await getImport(job.id);
    expect(preview.rows[0].notes).toEqual(['New brand "Pran" will be created']);
    expect(preview.rows[3].messages).toEqual(['Category: "Grocery" not found']);
    expect(preview.rows[4].messages.join(" ")).toMatch(/Purchase Price/);

    const res = await commitImport(auth, job.id, meta);
    expect(res).toMatchObject({ imported: 1, newBrands: 1 });
    const p = await prisma.product.findFirstOrThrow({ where: { name: "Mango Juice" }, include: { brand: true, subcategory: true } });
    expect(p).toMatchObject({ code: "P00001", brand: { name: "Pran" }, subcategory: { name: "Juice" } });
    await expect(commitImport(auth, job.id, meta)).rejects.toMatchObject({ code: "BUSINESS_RULE" });
  });

  it("refuses to commit when the data changed after the preview", async () => {
    const job = await up("SUPPLIERS", csv("Company Name,Mobile", "Karim Traders,01711000000"));
    await prisma.supplier.create({ data: { code: "S9", companyName: "Someone", mobile: "+8801711000000" } });
    await expect(commitImport(auth, job.id, meta)).rejects.toMatchObject({ message: expect.stringContaining("Upload the file again") });
    expect((await getImport(job.id)).status).toBe("VALIDATED");
    await cancelImport(auth, job.id, meta);
    await expect(commitImport(auth, job.id, meta)).rejects.toMatchObject({ code: "BUSINESS_RULE" });
  });

  it("customers: defaults the type and price tier, flags repeated mobiles", async () => {
    const job = await up("CUSTOMERS", csv("Name,Mobile,Type,Credit Limit", "Rahim,01811000000,wholesale,20000", "Karim,01811000000,,", "Jamal,01911000000,shop,"));
    expect(job).toMatchObject({ validRows: 1, duplicateRows: 1, errorRows: 1 });
    await commitImport(auth, job.id, meta);
    expect(await prisma.customer.findFirstOrThrow({ where: { name: "Rahim" } })).toMatchObject({ code: "C00001", type: "WHOLESALE", defaultTier: "WHOLESALE" });
  });
});

describe("opening balances", () => {
  it("opening stock posts movements and Dr Inventory / Cr Opening Equity, once per product", async () => {
    const a = await makeProduct({ name: "Soap" });
    const b = await makeProduct({ name: "Rice", kg: true });
    const [ca, cb] = await Promise.all([a, b].map((p) => prisma.product.findUniqueOrThrow({ where: { id: p.id } })));
    const job = await up("OPENING_STOCK", csv("Product Code,Quantity,Unit Cost", `${ca.code},10,50`, `${cb.code},25.5,80`, `${ca.code},1,1`, "NOPE,1,1"), "o.csv", "2026-07-01");
    expect(job).toMatchObject({ validRows: 2, duplicateRows: 1, errorRows: 1 });
    const res = await approveImport(job.id);
    expect(res).toMatchObject({ status: "COMMITTED", value: "2540.00" });
    expect(await bal("INVENTORY")).toBe("2540.00");
    expect(await bal("OPENING_EQUITY")).toBe("2540.00");
    expect((await prisma.inventory.findFirstOrThrow({ where: { productId: b.id } })).avgCost.toFixed(4)).toBe("80.0000");
    const again = await up("OPENING_STOCK", csv("Product Code,Quantity,Unit Cost", `${ca.code},1,1`), "o.csv", "2026-07-01");
    expect(again).toMatchObject({ status: "FAILED", errorRows: 1 });
    await ledgersOk();
  });

  it("supplier and customer opening balances post to the party ledgers with advances", async () => {
    const s1 = await prisma.supplier.create({ data: { code: "S1", companyName: "Karim Traders", mobile: "01711111111" } });
    await prisma.supplier.create({ data: { code: "S2", companyName: "Advance Co", mobile: "01711111112" } });
    const job = await up("SUPPLIER_OPENING_BALANCES", csv("Supplier Code,Amount", "s1,\"12,000.00\"", "S2,-500", "S3,10", "S1,1"), "s.csv", "2026-07-01");
    expect(job).toMatchObject({ validRows: 2, errorRows: 1, duplicateRows: 1 });
    await approveImport(job.id);
    expect((await supplierBalances(prisma, [s1.id])).get(s1.id)).toBe("12000.00");
    expect(await bal("AP")).toBe("11500.00");
    expect(await bal("OPENING_EQUITY")).toBe("-11500.00");
    expect((await up("SUPPLIER_OPENING_BALANCES", csv("Supplier Code,Amount", "S1,5"), "s.csv", "2026-07-01")).duplicateRows).toBe(1);

    await prisma.customer.create({ data: { code: "C1", name: "Rahim", mobile: "01811111111", type: "RETAIL", defaultTier: "RETAIL" } });
    const cj = await up("CUSTOMER_OPENING_BALANCES", csv("Customer Code,Amount", "C1,5250.50"), "c.csv", "2026-07-01");
    await approveImport(cj.id);
    expect(await bal("AR")).toBe("5250.50");
    await ledgersOk();
  });
});
