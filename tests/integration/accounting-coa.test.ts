/**
 * Phase 4 steps 2–3: Chart of Accounts (M1; D3, C5) and money accounts (M2; D4).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { postJournal } from "@/server/posting/journal";
import { accountOptions, accountTree, createAccount, deleteAccount, setAccountActive, updateAccount } from "@/server/modules/accounting/coa";
import { createMoneyAccount, listMoneyAccounts, setMoneyAccountActive, updateMoneyAccount } from "@/server/modules/accounting/money-accounts";
import { GET as accountsGet, POST as accountsPost } from "@/app/api/v1/accounts/route";
import { POST as moneyPost } from "@/app/api/v1/money-accounts/route";
import { call } from "../http";
import { freshDb, meta, superAdmin, userWithRole } from "../helpers";

type Who = Awaited<ReturnType<typeof superAdmin>>;
let admin: Who;
const group = async (code: string) => (await prisma.chartOfAccount.findUniqueOrThrow({ where: { code } })).id;
const post = (lines: Parameters<typeof postJournal>[1]["lines"]) =>
  withTx((tx) => postJournal(tx, { date: "2026-12-15", source: "OPENING_BALANCE", narration: "test", userId: admin.user.id, lines }));

beforeAll(async () => {
  await freshDb();
  admin = await superAdmin();
});

describe("Chart of Accounts", () => {
  it("creates an account under a group, taking the group's type", async () => {
    const a = await createAccount(admin.auth, { code: "6150", name: "Generator Fuel", parentId: await group("6000") }, meta);
    expect(a).toMatchObject({ type: "EXPENSE", normalBalance: "DEBIT", isGroup: false, isSystem: false });
    await expect(createAccount(admin.auth, { code: "6150", name: "Again", parentId: await group("6000") }, meta)).rejects.toThrow(/already used/);
    await expect(createAccount(admin.auth, { code: "6160", name: "Under a leaf", parentId: await group("6100") }, meta)).rejects.toThrow(/must be a group/);
    expect(await prisma.auditLog.count({ where: { entity: "ChartOfAccount", entityId: a.id, action: "CREATE" } })).toBe(1);
  });

  it("renames a system account but refuses any other change", async () => {
    const id = await group("6900");
    await updateAccount(admin.auth, id, { name: "Miscellaneous Expenses" }, meta);
    const cash = await group("1110");
    await updateAccount(admin.auth, cash, { name: "Cash in Hand (main)" }, meta);
    await expect(updateAccount(admin.auth, cash, { name: "Cash", code: "1199" }, meta)).rejects.toThrow(/Only the name of a system account/);
    await expect(setAccountActive(admin.auth, cash, false, meta)).rejects.toThrow(/System accounts cannot be deactivated/);
    await expect(deleteAccount(admin.auth, cash, meta)).rejects.toThrow(/System accounts cannot be deleted/);
  });

  it("keeps a posted account's code and group, deactivates only at zero balance, never deletes it", async () => {
    const acc = await createAccount(admin.auth, { code: "1510", name: "Staff Advances", parentId: await group("1000") }, meta);
    // Unused: code can change, it can be deleted.
    await updateAccount(admin.auth, acc.id, { name: "Staff Advances", code: "1520" }, meta);
    await post([{ account: { id: acc.id }, debit: "500" }, { account: { key: "OPENING_EQUITY" }, credit: "500" }]);
    await expect(updateAccount(admin.auth, acc.id, { name: "Staff Advances", code: "1530" }, meta)).rejects.toThrow(/has postings/);
    await expect(setAccountActive(admin.auth, acc.id, false, meta)).rejects.toThrow(/balance is 500.00/);
    await expect(deleteAccount(admin.auth, acc.id, meta)).rejects.toThrow(/postings cannot be deleted/);
    await post([{ account: { key: "OPENING_EQUITY" }, debit: "500" }, { account: { id: acc.id }, credit: "500" }]);
    await setAccountActive(admin.auth, acc.id, false, meta);
    expect((await prisma.chartOfAccount.findUniqueOrThrow({ where: { id: acc.id } })).isActive).toBe(false);
    await updateAccount(admin.auth, acc.id, { name: "Staff Advances (old)" }, meta); // rename still allowed (audited)
    const unused = await createAccount(admin.auth, { code: "6170", name: "Unused", parentId: await group("6000") }, meta);
    await deleteAccount(admin.auth, unused.id, meta);
    expect(await prisma.chartOfAccount.findUnique({ where: { id: unused.id } })).toBeNull();
  });

  it("derives balances (groups include their accounts) and never stores them", async () => {
    const tree = await accountTree();
    const assets = tree.find((r) => r.code === "1000")!;
    const equity3900 = tree.find((r) => r.code === "3900")!;
    expect(assets.isGroup).toBe(true);
    expect(assets.balance).toBe("0.00");
    expect(equity3900.balance).toBe("0.00");
  });

  it("filters restricted accounts out of the pickers (D9, D10, C3)", async () => {
    const jv = (await accountOptions("jv")).map((a) => a.systemKey);
    for (const k of ["INVENTORY", "SR_RECEIVABLE", "COMMISSION_PAYABLE", "RETAINED_EARNINGS", "COGS", "ROUNDING"]) expect(jv).not.toContain(k);
    expect(jv).toEqual(expect.arrayContaining(["AR", "AP", "OPENING_EQUITY", "CASH"]));
    const counter = await accountOptions("counter");
    expect(counter.map((a) => a.systemKey)).not.toEqual(expect.arrayContaining(["AR"]));
    for (const k of ["AR", "AP", "OPENING_EQUITY", "SALES_RETAIL", "CASH"]) expect(counter.map((a) => a.systemKey)).not.toContain(k);
    expect((await accountOptions("expense-category")).every((a) => a.type === "EXPENSE" && a.systemKey !== "COGS")).toBe(true);
    expect((await accountOptions("income-category")).map((a) => a.systemKey)).not.toContain("SALES_WHOLESALE");
  });
});

describe("money accounts", () => {
  it("creates petty cash as a sibling of 1110 (D4), banks and wallets under their groups", async () => {
    const petty = await createMoneyAccount(admin.auth, { name: "Petty Cash", kind: "CASH" }, meta);
    expect(petty.ledgerCode).toBe("1115");
    const coa = await prisma.chartOfAccount.findUniqueOrThrow({ where: { id: petty.coaId }, include: { parent: true } });
    expect(coa.parent?.code).toBe("1100");
    expect(await prisma.chartOfAccount.findUniqueOrThrow({ where: { code: "1110" } })).toMatchObject({ isGroup: false, systemKey: "CASH" });
    const second = await createMoneyAccount(admin.auth, { name: "Showroom Cash", kind: "CASH" }, meta);
    expect(second.ledgerCode).toBe("1116");
    await expect(createMoneyAccount(admin.auth, { name: "No bank", kind: "BANK" }, meta)).rejects.toThrow(/Bank name is required/);
    const bank = await createMoneyAccount(admin.auth, { name: "Test Bank Current", kind: "BANK", bankName: "Test Bank", branch: "Main", accountNumber: "0000123456789" }, meta);
    expect(bank.ledgerCode).toBe("1121");
    const wallet = await createMoneyAccount(admin.auth, { name: "Test Wallet", kind: "MOBILE_BANKING", bankName: "Wallet", accountNumber: "01700000000" }, meta);
    expect(wallet.ledgerCode).toBe("1131");
    const list = await listMoneyAccounts();
    expect(list.find((a) => a.id === bank.id)?.maskedNumber).toBe("••••6789");
    // The audit log never holds the full account number.
    const log = await prisma.auditLog.findFirstOrThrow({ where: { entity: "MoneyAccount", entityId: bank.id } });
    expect(JSON.stringify(log.after)).not.toContain("0000123456789");
  });

  it("renames the ledger with the account and deactivates only at zero balance", async () => {
    const acc = await createMoneyAccount(admin.auth, { name: "Counter Cash", kind: "CASH" }, meta);
    await updateMoneyAccount(admin.auth, acc.id, { name: "Front Counter Cash" }, meta);
    expect((await prisma.chartOfAccount.findUniqueOrThrow({ where: { id: acc.coaId } })).name).toBe("Front Counter Cash");
    await post([{ account: { id: acc.coaId }, debit: "100" }, { account: { key: "OPENING_EQUITY" }, credit: "100" }]);
    await expect(setMoneyAccountActive(admin.auth, acc.id, false, meta)).rejects.toThrow(/balance is 100.00/);
    // Also refused in the database.
    await expect(prisma.moneyAccount.update({ where: { id: acc.id }, data: { isActive: false } })).rejects.toThrow(/DMS_ACCOUNT_PROTECTED/);
    await post([{ account: { key: "OPENING_EQUITY" }, debit: "100" }, { account: { id: acc.coaId }, credit: "100" }]);
    await setMoneyAccountActive(admin.auth, acc.id, false, meta);
    expect((await prisma.chartOfAccount.findUniqueOrThrow({ where: { id: acc.coaId } })).isActive).toBe(false);
    const main = await prisma.moneyAccount.findFirstOrThrow({ where: { coa: { systemKey: "CASH" } } });
    await expect(setMoneyAccountActive(admin.auth, main.id, false, meta)).rejects.toThrow(/main Cash in Hand/);
    await expect(prisma.moneyAccount.update({ where: { id: main.id }, data: { kind: "BANK" } })).rejects.toThrow(/DMS_ACCOUNT_PROTECTED/);
  });
});

describe("API permissions (D6: no new grants)", () => {
  it("lets the Accountant manage accounts, the Manager only view, others nothing", async () => {
    const accountant = await userWithRole("ACCOUNTANT");
    const manager = await userWithRole("MANAGER");
    const dataEntry = await userWithRole("DATA_ENTRY_OPERATOR");
    const body = { code: "6180", name: "Courier", parentId: await group("6000") };
    expect((await call(accountsPost, "/api/v1/accounts", accountant, { method: "POST", body })).status).toBe(200);
    expect((await call(accountsPost, "/api/v1/accounts", manager, { method: "POST", body: { ...body, code: "6181" } })).status).toBe(403);
    expect((await call(accountsGet, "/api/v1/accounts", manager)).status).toBe(200);
    expect((await call(accountsGet, "/api/v1/accounts", dataEntry)).status).toBe(403);
    expect((await call(moneyPost, "/api/v1/money-accounts", manager, { method: "POST", body: { name: "X", kind: "CASH" } })).status).toBe(403);
    const r = await call(accountsPost, "/api/v1/accounts", accountant, { method: "POST", body: { ...body, code: "12" } });
    expect(r.status).toBe(422);
  });
});
