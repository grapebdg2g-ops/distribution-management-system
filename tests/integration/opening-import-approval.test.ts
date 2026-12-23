import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ownerDb } from "../owner-db";
import { cancelImport, commitImport, getImport, submitImport, uploadImport } from "@/server/modules/imports/service";
import { decide } from "@/server/modules/approvals/decide";
import { createPurchase, postPurchase } from "@/server/modules/purchases/service";
import { supplierBalances } from "@/server/modules/suppliers/service";
import { systemAccount } from "@/server/posting/accounts";
import { accountBalance } from "@/server/posting/ledger";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, makeProduct, meta, superAdmin, userWithRole } from "../helpers";
import type { AuthContext } from "@/server/auth/session";

/**
 * Owner's decision (15-12-2026): opening stock, customer and supplier opening balances (like cash &
 * bank balances) post only after an independent second person approves them. The data is validated
 * again at submission and at approval, every step is audited, and posted records cannot be changed.
 */

let uploader: AuthContext;
let accountant: AuthContext;
let soap: { id: string; code: string };
let supplierId: string;
let customerId: string;

beforeEach(async () => {
  await freshDb();
  uploader = (await superAdmin()).auth;
  accountant = (await userWithRole("ACCOUNTANT")).auth;
  const p = await makeProduct({ name: "Soap" });
  soap = { id: p.id, code: (await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).code };
  supplierId = (await prisma.supplier.create({ data: { code: "S1", companyName: "Karim Traders", mobile: "01711111111" } })).id;
  customerId = (await prisma.customer.create({ data: { code: "C1", name: "Rahim", mobile: "01811111111", type: "RETAIL", defaultTier: "RETAIL" } })).id;
});

const FILES = {
  OPENING_STOCK: () => `Product Code,Quantity,Unit Cost\n${soap.code},10,50\n`,
  CUSTOMER_OPENING_BALANCES: () => "Customer Code,Amount\nC1,5250.50\n",
  SUPPLIER_OPENING_BALANCES: () => "Supplier Code,Amount\nS1,-500\n",
} as const;
type T = keyof typeof FILES;
const up = (type: T, actor = uploader) => uploadImport(actor, { type, fileName: `${type}.csv`, date: "2026-07-01", buf: Buffer.from(FILES[type]()) }, meta);
const pending = (jobId: string) => prisma.approvalRequest.findFirstOrThrow({ where: { entity: "ImportJob", entityId: jobId, status: "PENDING" } });
const bal = async (key: string) => (await accountBalance(prisma, (await systemAccount(prisma, key as never)).id)).toFixed(2);
const ledgersOk = async () => expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
const actions = async (jobId: string) => (await prisma.auditLog.findMany({ where: { entityId: jobId }, orderBy: { createdAt: "asc" } })).map((a) => a.action);

describe.each(Object.keys(FILES) as T[])("%s needs independent approval", (type) => {
  it("cannot be imported directly; the uploader and users without accounting approval rights cannot approve it", async () => {
    const job = await up(type);
    expect(job.status).toBe("VALIDATED");
    await expect(commitImport(uploader, job.id, meta)).rejects.toMatchObject({ message: expect.stringContaining("Submit it for approval") });
    await submitImport(uploader, job.id, meta);
    const req = await pending(job.id);
    expect(req.type).toBe("OPENING_BALANCE_IMPORT");

    await expect(decide(uploader, req.id, "APPROVED", null, meta)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(decide((await userWithRole("MANAGER")).auth, req.id, "APPROVED", null, meta)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(decide((await userWithRole("DATA_ENTRY_OPERATOR")).auth, req.id, "APPROVED", null, meta)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await prisma.journalEntry.count({ where: { sourceId: job.id } })).toBe(0);
    expect(await prisma.stockMovement.count({ where: { sourceId: job.id } })).toBe(0);

    expect(await decide(accountant, req.id, "APPROVED", "Checked against the go-live list", meta)).toMatchObject({ status: "COMMITTED" });
    expect((await getImport(job.id)).status).toBe("COMMITTED");
    expect(await actions(job.id)).toEqual(["IMPORT_UPLOAD", "REQUEST_APPROVAL", "IMPORT_COMMIT", "APPROVE"]);
    expect(await prisma.notification.count({ where: { userId: uploader.user.id, type: "APPROVAL_DECIDED" } })).toBe(1);
    await ledgersOk();
  });

  it("a rejection needs a reason, is audited, cancels the import and posts nothing", async () => {
    const job = await up(type);
    await submitImport(uploader, job.id, meta);
    const req = await pending(job.id);
    await expect(decide(accountant, req.id, "REJECTED", " ", meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await decide(accountant, req.id, "REJECTED", "Figures do not match the stock count", meta);
    expect((await getImport(job.id)).status).toBe("CANCELLED");
    expect(await prisma.journalEntry.count({ where: { sourceId: job.id } })).toBe(0);
    expect(await actions(job.id)).toEqual(["IMPORT_UPLOAD", "REQUEST_APPROVAL", "REJECT"]);
    const rejected = await prisma.auditLog.findFirstOrThrow({ where: { entityId: job.id, action: "REJECT" } });
    expect(rejected.after).toMatchObject({ note: "Figures do not match the stock count" });
  });
});

describe("independence, re-validation and protection of posted opening imports", () => {
  it("neither the uploader nor the submitter may approve", async () => {
    const job = await up("SUPPLIER_OPENING_BALANCES");
    const manager = (await userWithRole("MANAGER")).auth;
    await submitImport(manager, job.id, meta); // a different importer submits the file
    const req = await pending(job.id);
    expect(req.requestedById).toBe(manager.user.id);
    const adminChecker = (await userWithRole("ADMIN")).auth;
    // An Admin who uploaded is refused; an Accountant who submitted would be refused too
    await expect(decide(uploader, req.id, "APPROVED", null, meta)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(decide(manager, req.id, "APPROVED", null, meta)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await decide(adminChecker, req.id, "APPROVED", null, meta)).toMatchObject({ status: "COMMITTED" });
  });

  it("is validated again at submission: a file that no longer matches the books cannot be submitted", async () => {
    const job = await up("OPENING_STOCK");
    const p = await createPurchase(uploader, { date: "2026-12-01", supplierId, items: [{ productId: soap.id, qty: "1", rate: "50" }] }, meta);
    await postPurchase(uploader, p.id, {}, meta); // Soap now has stock history
    await expect(submitImport(uploader, job.id, meta)).rejects.toMatchObject({ message: expect.stringContaining("The data changed") });
    expect(await prisma.approvalRequest.count({ where: { entityId: job.id } })).toBe(0);
  });

  it("is validated again at approval: nothing posts if the books changed while it waited", async () => {
    const job = await up("OPENING_STOCK");
    await submitImport(uploader, job.id, meta);
    const p = await createPurchase(uploader, { date: "2026-12-01", supplierId, items: [{ productId: soap.id, qty: "1", rate: "50" }] }, meta);
    await postPurchase(uploader, p.id, {}, meta);
    const req = await pending(job.id);
    await expect(decide(accountant, req.id, "APPROVED", null, meta)).rejects.toMatchObject({ message: expect.stringContaining("The data changed") });
    expect(await prisma.stockMovement.count({ where: { sourceId: job.id } })).toBe(0);
    expect((await getImport(job.id)).status).toBe("VALIDATED");
    expect((await pending(job.id)).id).toBe(req.id);
    // The checker rejects it and the file is uploaded again.
  });

  it("posts correct double entry for every opening import", async () => {
    for (const type of Object.keys(FILES) as T[]) {
      const job = await up(type);
      await submitImport(uploader, job.id, meta);
      await decide(accountant, (await pending(job.id)).id, "APPROVED", null, meta);
      const je = await prisma.journalEntry.findFirstOrThrow({ where: { sourceId: job.id }, include: { lines: true } });
      expect(je.source).toBe("OPENING_BALANCE");
      const dr = je.lines.reduce((s, l) => s + Number(l.debit), 0);
      const cr = je.lines.reduce((s, l) => s + Number(l.credit), 0);
      expect(dr).toBe(cr);
    }
    // Opening stock: Dr Inventory 500 (= stock ledger) · customer: Dr AR 5,250.50 · supplier advance: Dr AP 500
    expect(await bal("INVENTORY")).toBe("500.00");
    expect(await bal("AR")).toBe("5250.50");
    expect((await supplierBalances(prisma, [supplierId])).get(supplierId)).toBe("-500.00");
    const ar = await prisma.journalLine.aggregate({ where: { customerId }, _sum: { debit: true, credit: true } });
    expect(Number(ar._sum.debit) - Number(ar._sum.credit)).toBe(5250.5); // customer's own ledger
    expect(await bal("OPENING_EQUITY")).toBe("6250.50"); // credited 500 (stock) + 5,250.50 (receivable) + 500 (supplier advance)
    await ledgersOk();
  });

  it("posted records cannot be changed: journal, stock, the party's opening balance and the import itself", async () => {
    const stock = await up("OPENING_STOCK");
    await submitImport(uploader, stock.id, meta);
    await decide(accountant, (await pending(stock.id)).id, "APPROVED", null, meta);
    const sup = await up("SUPPLIER_OPENING_BALANCES");
    await submitImport(uploader, sup.id, meta);
    await decide(accountant, (await pending(sup.id)).id, "APPROVED", null, meta);

    const line = await prisma.journalLine.findFirstOrThrow({ where: { journalEntry: { sourceId: stock.id } } });
    await expect(ownerDb.journalLine.update({ where: { id: line.id }, data: { memo: "edited" } })).rejects.toThrow();
    const mv = await prisma.stockMovement.findFirstOrThrow({ where: { sourceId: stock.id } });
    await expect(ownerDb.stockMovement.update({ where: { id: mv.id }, data: { qty: "99" } })).rejects.toThrow();
    await expect(prisma.supplier.update({ where: { id: supplierId }, data: { openingBalance: "0" } })).rejects.toThrow(/DMS_OPENING_BALANCE_POSTED/);
    await expect(prisma.supplier.update({ where: { id: supplierId }, data: { contactPerson: "Abdul" } })).resolves.toBeTruthy(); // other fields still editable
    await expect(prisma.importJob.update({ where: { id: stock.id }, data: { validRows: 5 } })).rejects.toThrow(/DMS_IMPORT_COMMITTED/);
    await expect(ownerDb.importJob.delete({ where: { id: stock.id } })).rejects.toThrow(/DMS_IMPORT_COMMITTED/);
    await expect(cancelImport(uploader, stock.id, meta)).rejects.toMatchObject({ code: "BUSINESS_RULE" });
    await ledgersOk();
  });
});
