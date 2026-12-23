import { beforeEach, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { ownerDb } from "../owner-db";
import { commitImport, getImport, submitImport, uploadImport, cancelImport } from "@/server/modules/imports/service";
import { decide } from "@/server/modules/approvals/decide";
import { recordSupplierPayment } from "@/server/modules/purchases/service";
import { getSettings } from "@/server/modules/settings/service";
import { postJournal } from "@/server/posting/journal";
import { systemAccount } from "@/server/posting/accounts";
import { accountBalance } from "@/server/posting/ledger";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, fundAccount, meta, superAdmin, userWithRole } from "../helpers";
import type { AuthContext } from "@/server/auth/session";

/** Cash & bank opening balances (approved 15-12-2026): checked, previewed, approved by a second person, then posted. */

let uploader: AuthContext;
let accountant: AuthContext;
let cashId: string;

beforeEach(async () => {
  await freshDb();
  uploader = (await superAdmin()).auth;
  accountant = (await userWithRole("ACCOUNTANT")).auth;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
});

const HEAD = "Account Name,Type,Bank / Provider,Account Number,Branch,Opening Balance";
const csv = (...lines: string[]) => Buffer.from([HEAD, ...lines].join("\n"), "utf8");
const up = (buf: Buffer, date = "2026-07-01", actor = uploader) => uploadImport(actor, { type: "MONEY_ACCOUNT_OPENING_BALANCES", fileName: "cash-bank.csv", buf, date }, meta);
const requestOf = (jobId: string) => prisma.approvalRequest.findFirstOrThrow({ where: { entity: "ImportJob", entityId: jobId }, orderBy: { createdAt: "desc" } });
const balanceOf = async (moneyAccountId: string) => {
  const a = await prisma.moneyAccount.findUniqueOrThrow({ where: { id: moneyAccountId } });
  return (await accountBalance(prisma, a.coaId)).toFixed(2);
};
const equity = async () => (await accountBalance(prisma, (await systemAccount(prisma, "OPENING_EQUITY")).id)).toFixed(2);
const ledgersOk = async () => expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);

describe("cash & bank opening balance import", () => {
  it("validates every row and detects duplicates in the file and in the books", async () => {
    const job = await up(csv(
      "Cash in Hand,,,,,\"25,000.00\"",                                   // existing cash account
      "DBBL Current,BANK,Dutch-Bangla Bank,123-456-789,Motijheel,150000.50", // new bank account
      "bKash Wallet,MOBILE_BANKING,bKash,01711000000,,5000",                // new mobile-banking account
      "cash in hand,,,,,1",                                                 // repeated name
      "City Current,BANK,Dutch-Bangla Bank,123456789,,10",                  // same bank account number
      "Petty Cash,CASH,,,,100",                                             // new cash accounts not here
      "Unknown Account,,,,,100",                                            // new account without a type
      "New Bank,BANK,,,,100",                                               // bank name missing
      "X Bank,BANK,X,1,,-5",                                                // below zero
      "Y Bank,BANK,Y,2,,0",                                                 // zero
      "Cash in Hand,BANK,,,,5",                                             // wrong type for an existing account
    ));
    expect(job).toMatchObject({ status: "VALIDATED", totalRows: 11, validRows: 3, duplicateRows: 2, errorRows: 6 });
    const { rows } = await getImport(job.id);
    const msg = (n: number) => rows.find((r) => r.row === n)!;
    expect(msg(3).notes).toEqual(['New bank account "DBBL Current" will be created']);
    expect(msg(5).messages).toEqual(['"cash in hand" is repeated in this file']);
    expect(msg(6).messages).toEqual(["Dutch-Bangla Bank account 123456789 is repeated in this file"]);
    expect(msg(7).messages[0]).toMatch(/Use the existing cash account/);
    expect(msg(8).messages[0]).toMatch(/give BANK or MOBILE_BANKING/);
    expect(msg(9).messages).toEqual(["Bank / Provider: required for a new bank account"]);
    expect(msg(10).messages[0]).toMatch(/must be more than zero/);
    expect(msg(11).messages[0]).toMatch(/cannot be zero/);
    expect(msg(12).messages).toEqual(["Type: Cash in Hand is a CASH account"]);
    // Nothing is posted by a preview
    expect(await prisma.journalEntry.count({ where: { sourceId: job.id } })).toBe(0);
    expect(await prisma.moneyAccount.count()).toBe(1);
  });

  it("posts only after a second person with accounting approval rights approves it", async () => {
    const job = await up(csv(
      "Cash in Hand,,,,,25000",
      "DBBL Current,BANK,Dutch-Bangla Bank,1234567890,Motijheel,150000.50",
      "bKash Wallet,MOBILE_BANKING,bKash,01711000000,,5000",
    ));
    // Cannot be imported directly
    await expect(commitImport(uploader, job.id, meta)).rejects.toMatchObject({ message: expect.stringContaining("Submit it for approval") });
    const sub = await submitImport(uploader, job.id, meta);
    expect(sub.status).toBe("PENDING_APPROVAL");
    const req = await requestOf(job.id);
    expect(req).toMatchObject({ type: "OPENING_BALANCE_IMPORT", status: "PENDING", reason: expect.stringContaining("3 row(s), net ৳ 180000.50") });
    // Asking twice does not create a second request
    await submitImport(uploader, job.id, meta);
    expect(await prisma.approvalRequest.count({ where: { entityId: job.id } })).toBe(1);

    // The uploader cannot approve it; neither can a Manager (no accounting approval rights)
    await expect(decide(uploader, req.id, "APPROVED", null, meta)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const manager = (await userWithRole("MANAGER")).auth;
    await expect(decide(manager, req.id, "APPROVED", null, meta)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await prisma.journalEntry.count({ where: { sourceId: job.id } })).toBe(0);

    const res = await decide(accountant, req.id, "APPROVED", "Matched to bank statements", meta);
    expect(res).toMatchObject({ status: "COMMITTED", total: "180000.50", newAccounts: ["DBBL Current", "bKash Wallet"] });

    // One balanced entry: Dr each account / Cr Opening Balance Equity
    const je = await prisma.journalEntry.findFirstOrThrow({ where: { sourceId: job.id }, include: { lines: true } });
    expect(je.source).toBe("OPENING_BALANCE");
    expect(je.lines).toHaveLength(4);
    expect(await balanceOf(cashId)).toBe("25000.00");
    const dbbl = await prisma.moneyAccount.findUniqueOrThrow({ where: { name: "DBBL Current" }, include: { coa: { include: { parent: true } } } });
    expect(dbbl).toMatchObject({ kind: "BANK", bankName: "Dutch-Bangla Bank", accountNumber: "1234567890", branch: "Motijheel" });
    expect(dbbl.coa).toMatchObject({ code: "112001", type: "ASSET", isGroup: false, parent: { code: "1120" } });
    expect(await balanceOf(dbbl.id)).toBe("150000.50");
    const bkash = await prisma.moneyAccount.findUniqueOrThrow({ where: { name: "bKash Wallet" }, include: { coa: true } });
    expect(bkash.coa.code).toBe("113001");
    expect(await equity()).toBe("180000.50"); // credit-normal account
    expect(await requestOf(job.id)).toMatchObject({ status: "APPROVED", decidedById: accountant.user.id, decisionNote: "Matched to bank statements" });
    expect((await getImport(job.id)).status).toBe("COMMITTED");

    // Audited: upload, approval request, approval with the result, and commit
    const actions = (await prisma.auditLog.findMany({ where: { entityId: job.id }, orderBy: { createdAt: "asc" } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["IMPORT_UPLOAD", "REQUEST_APPROVAL", "IMPORT_COMMIT", "APPROVE"]));
    expect(await prisma.notification.count({ where: { userId: uploader.user.id, type: "APPROVAL_DECIDED" } })).toBe(1);

    // Once per account: a second file is a duplicate
    const again = await up(csv("Cash in Hand,,,,,10"));
    expect(again).toMatchObject({ validRows: 0, duplicateRows: 1, status: "FAILED" });
    await ledgersOk();
  });

  it("posted opening balances cannot be edited or deleted, and the account balance is never stored", async () => {
    const job = await up(csv("Cash in Hand,,,,,25000"));
    await submitImport(uploader, job.id, meta);
    await decide(accountant, (await requestOf(job.id)).id, "APPROVED", null, meta);
    const line = await prisma.journalLine.findFirstOrThrow({ where: { journalEntry: { sourceId: job.id }, debit: { gt: 0 } } });
    await expect(ownerDb.journalLine.update({ where: { id: line.id }, data: { debit: "99999" } })).rejects.toThrow();
    await expect(ownerDb.journalEntry.delete({ where: { id: line.journalEntryId } })).rejects.toThrow();
    expect(await balanceOf(cashId)).toBe("25000.00");
    // The money-account row has no balance column to edit
    expect(Object.keys(await prisma.moneyAccount.findUniqueOrThrow({ where: { id: cashId } }))).not.toContain("balance");
    // The import cannot be cancelled or committed again
    await expect(cancelImport(uploader, job.id, meta)).rejects.toMatchObject({ message: expect.stringContaining("already committed") });
  });

  it("rejection needs a reason, cancels the import and posts nothing", async () => {
    const job = await up(csv("Cash in Hand,,,,,25000"));
    await submitImport(uploader, job.id, meta);
    const req = await requestOf(job.id);
    await expect(decide(accountant, req.id, "REJECTED", "", meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await decide(accountant, req.id, "REJECTED", "Cash count was 24,500", meta)).toMatchObject({ status: "CANCELLED" });
    expect((await getImport(job.id)).status).toBe("CANCELLED");
    expect(await prisma.journalEntry.count({ where: { sourceId: job.id } })).toBe(0);
    expect(await requestOf(job.id)).toMatchObject({ status: "REJECTED" });
    await expect(submitImport(uploader, job.id, meta)).rejects.toMatchObject({ message: "This import is cancelled" });
  });

  it("is checked again on approval: nothing posts if the books changed after the preview", async () => {
    const job = await up(csv("Cash in Hand,,,,,25000"));
    await submitImport(uploader, job.id, meta);
    await fundAccount(cashId, "100"); // another opening balance reached the books meanwhile
    const req = await requestOf(job.id);
    await expect(decide(accountant, req.id, "APPROVED", null, meta)).rejects.toMatchObject({ message: expect.stringContaining("The data changed") });
    expect(await requestOf(job.id)).toMatchObject({ status: "PENDING" });
    expect(await balanceOf(cashId)).toBe("100.00");
  });

  it("refuses an opening date after money has already moved through the account", async () => {
    await withTx((tx) => postJournal(tx, {
      date: "2026-08-01", source: "INCOME", sourceId: null, narration: "test income", userId: uploader.user.id,
      lines: [{ account: { key: "CASH" }, debit: "500" }, { account: { key: "OTHER_INCOME" }, credit: "500" }],
    }));
    const late = await up(csv("Cash in Hand,,,,,25000"), "2026-09-01");
    expect(late.errorRows).toBe(1);
    expect((await getImport(late.id)).rows[0].messages[0]).toMatch(/already has transactions before 01-09-2026/);
    expect((await up(csv("Cash in Hand,,,,,25000"), "2026-07-01")).validRows).toBe(1);
  });

  it("once posted, supplier payments pass the overdraw control, which stays BLOCK by default", async () => {
    expect((await getSettings())["payments.overdrawPolicy"]).toBe("BLOCK");
    const supplierId = (await prisma.supplier.create({ data: { code: "S1", companyName: "Karim Traders", mobile: "01711111111" } })).id;
    const pay = (amount: string) => recordSupplierPayment(uploader, { supplierId, date: "2026-12-01", moneyAccountId: cashId, amount }, meta);
    await expect(pay("100")).rejects.toMatchObject({ details: { code: "INSUFFICIENT_FUNDS" } });

    const job = await up(csv("Cash in Hand,,,,,25000"));
    await submitImport(uploader, job.id, meta);
    await decide(accountant, (await requestOf(job.id)).id, "APPROVED", null, meta);
    await pay("25000");
    await expect(pay("0.01")).rejects.toMatchObject({ details: { code: "INSUFFICIENT_FUNDS" } });
    await ledgersOk();
  });
});
