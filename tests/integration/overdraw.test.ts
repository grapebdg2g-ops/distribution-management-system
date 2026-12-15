import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createPurchase, postPurchase, recordSupplierPayment } from "@/server/modules/purchases/service";
import { updateSettings } from "@/server/modules/settings/service";
import { accountBalance } from "@/server/posting/ledger";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, fundAccount, makeProduct, meta, superAdmin, userWithRole } from "../helpers";
import type { AuthContext } from "@/server/auth/session";

let admin: AuthContext;
let manager: AuthContext; // can post purchases and payments, cannot approve accounting
let accountant: AuthContext; // can approve accounting
let supplierId: string;
let cashId: string;
let productId: string;

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  manager = (await userWithRole("MANAGER")).auth;
  accountant = (await userWithRole("ACCOUNTANT")).auth;
  supplierId = (await prisma.supplier.create({ data: { code: "S1", companyName: "Karim Traders", mobile: "01711111111" } })).id;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  productId = (await makeProduct({ name: "Soap" })).id;
});

const pay = (who: AuthContext, amount: string, extra: Record<string, unknown> = {}) =>
  recordSupplierPayment(who, { supplierId, date: "2026-12-10", moneyAccountId: cashId, amount, confirmDuplicate: true, ...extra }, meta);
const cash = async () => {
  const acc = await prisma.moneyAccount.findUniqueOrThrow({ where: { id: cashId } });
  return (await accountBalance(prisma, acc.coaId)).toFixed(2);
};
const policy = (value: string) => updateSettings(admin, { "payments.overdrawPolicy": value }, meta);

describe("cash / bank overdraw control", () => {
  it("blocks by default: a payment above the balance is refused and nothing is posted; paying down to zero is fine", async () => {
    await fundAccount(cashId, "1000", "2026-12-01");
    const err = await pay(admin, "1000.01").catch((e) => e);
    expect(err).toMatchObject({ code: "BUSINESS_RULE", details: { code: "INSUFFICIENT_FUNDS", canOverride: false } });
    expect(err.details.accounts[0]).toMatchObject({ available: "1000.00", required: "1000.01" });
    expect(await prisma.purchasePayment.count()).toBe(0);
    expect(await cash()).toBe("1000.00");

    await pay(admin, "1000");
    expect(await cash()).toBe("0.00");
    await expect(pay(admin, "0.01")).rejects.toMatchObject({ details: { code: "INSUFFICIENT_FUNDS" } });
  });

  it("checks every day from the payment date on, so a back-dated payment cannot overdraw an earlier day", async () => {
    await fundAccount(cashId, "1000", "2026-12-01");
    await pay(admin, "800"); // 10-12: balance 200
    // Dated 05-12: that day still has 1,000, but 10-12 would fall to −300.
    await expect(recordSupplierPayment(admin, { supplierId, date: "2026-12-05", moneyAccountId: cashId, amount: "500", confirmDuplicate: true }, meta))
      .rejects.toMatchObject({ details: { code: "INSUFFICIENT_FUNDS", accounts: [{ available: "200.00" }] } });
    // Money that only arrives later does not cover an earlier payment.
    await fundAccount(cashId, "5000", "2026-12-12");
    await expect(recordSupplierPayment(admin, { supplierId, date: "2026-12-11", moneyAccountId: cashId, amount: "300", confirmDuplicate: true }, meta))
      .rejects.toMatchObject({ details: { code: "INSUFFICIENT_FUNDS" } });
    await recordSupplierPayment(admin, { supplierId, date: "2026-12-12", moneyAccountId: cashId, amount: "300", confirmDuplicate: true }, meta);
  });

  it("adds up a purchase's cash-paid costs and the amount paid at posting; a refusal leaves the purchase a draft", async () => {
    await fundAccount(cashId, "500", "2026-12-01");
    const p = await createPurchase(admin, {
      date: "2026-12-10", supplierId, items: [{ productId, qty: "10", rate: "100" }],
      costs: [{ description: "Labour", amount: "200", paidFromAccountId: cashId }],
    }, meta);
    await expect(postPurchase(admin, p.id, { paidAmount: "301", moneyAccountId: cashId }, meta)).rejects.toMatchObject({ details: { code: "INSUFFICIENT_FUNDS" } });
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("DRAFT");
    expect(await prisma.stockMovement.count()).toBe(0);
    expect(await prisma.journalEntry.count({ where: { source: "PURCHASE" } })).toBe(0);

    await postPurchase(admin, p.id, { paidAmount: "300", moneyAccountId: cashId }, meta);
    expect(await cash()).toBe("0.00");
  });

  it("override policy: only an accounting approver with a reason may overdraw, and it is audited", async () => {
    await policy("APPROVER_OVERRIDE");
    await fundAccount(cashId, "100", "2026-12-01");
    await expect(pay(manager, "150")).rejects.toMatchObject({ details: { code: "INSUFFICIENT_FUNDS", canOverride: false } });
    await expect(pay(manager, "150", { overdrawReason: "Owner will deposit cash tonight" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(pay(accountant, "150")).rejects.toMatchObject({ details: { code: "INSUFFICIENT_FUNDS", canOverride: true } });

    await pay(accountant, "150", { overdrawReason: "Owner will deposit cash tonight" });
    expect(await cash()).toBe("-50.00");
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "OVERDRAW_OVERRIDE" } });
    expect(log.userId).toBe(accountant.user.id);
    expect(JSON.stringify(log.after)).toContain("Owner will deposit cash tonight");
    expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
  });

  it("block policy refuses even an approver's override; allow policy skips the check", async () => {
    await expect(pay(admin, "10", { overdrawReason: "Testing the block policy" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await policy("ALLOW");
    await pay(manager, "10");
    expect(await cash()).toBe("-10.00");
  });

  it("two payments racing for the same money: only one gets through", async () => {
    await fundAccount(cashId, "1000", "2026-12-01");
    const r = await Promise.allSettled([pay(admin, "600"), pay(admin, "600")]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await cash()).toBe("400.00");
  });

  it("only users who can approve settings may change the policy", async () => {
    await expect(updateSettings(manager, { "payments.overdrawPolicy": "ALLOW" }, meta)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(policy("SOMETIMES")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });
});
