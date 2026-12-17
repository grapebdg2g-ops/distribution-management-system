/**
 * Phase 4 step 5 (M3): receipt, payment, contra and journal vouchers; JV approval (D1, C1, C2);
 * account restrictions (D9, D10, C3); voucher reversal (D7).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { runChecks } from "../../scripts/verify-ledgers";
import { prisma } from "@/server/db";
import { createVoucher, deleteVoucher, getVoucher, postVoucher, updateVoucher } from "@/server/modules/accounting/vouchers";
import { reverseDocument } from "@/server/modules/accounting/reversals";
import { decide } from "@/server/modules/approvals/decide";
import { accountBalance, customerBalance } from "@/server/posting/ledger";
import { POST as voucherPost } from "@/app/api/v1/vouchers/route";
import { call } from "../http";
import { freshDb, fundAccount, meta, superAdmin, userWithRole } from "../helpers";

type Who = Awaited<ReturnType<typeof userWithRole>>;
let maker: Who, checker: Who;
const acc: Record<string, string> = {};
let cashMoney: string, customerId: string;
const D8 = "2026-12-01";

const line = (accountId: string, debit: string, credit = "0", extra: Record<string, string> = {}) => ({ accountId, debit, credit, ...extra });
const draft = (type: string, lines: ReturnType<typeof line>[], narration = "Test voucher") => createVoucher(maker.auth, { type, date: D8, narration, lines }, meta);

beforeAll(async () => {
  await freshDb();
  await superAdmin();
  maker = await userWithRole("ACCOUNTANT");
  checker = await userWithRole("ACCOUNTANT");
  for (const [k, where] of Object.entries({
    cash: { systemKey: "CASH" }, ar: { systemKey: "AR" }, ap: { systemKey: "AP" }, obe: { systemKey: "OPENING_EQUITY" }, inv: { systemKey: "INVENTORY" },
    other: { systemKey: "OTHER_INCOME" }, capital: { code: "3100" }, rent: { code: "6200" },
  })) acc[k] = (await prisma.chartOfAccount.findFirstOrThrow({ where })).id;
  const bankGroup = await prisma.chartOfAccount.findUniqueOrThrow({ where: { code: "1120" } });
  const bankCoa = await prisma.chartOfAccount.create({ data: { code: "1121", name: "Test Bank", type: "ASSET", normalBalance: "DEBIT", parentId: bankGroup.id } });
  await prisma.moneyAccount.create({ data: { name: "Test Bank", kind: "BANK", coaId: bankCoa.id, bankName: "Test" } });
  acc.bank = bankCoa.id;
  cashMoney = (await prisma.moneyAccount.findFirstOrThrow({ where: { coaId: acc.cash } })).id;
  await fundAccount(cashMoney, "100000", "2026-07-01");
  customerId = (await prisma.customer.create({ data: { code: "C-V-1", name: "Voucher Customer", mobile: "01711111112", type: "RETAIL", defaultTier: "RETAIL" } })).id;
});

describe("voucher rules by type", () => {
  it("posts a receipt voucher with an RV number; drafts touch nothing", async () => {
    const d = await draft("RECEIPT", [line(acc.cash, "1500"), line(acc.other, "0", "1500")]);
    expect(d.status).toBe("DRAFT");
    expect(await prisma.journalEntry.count({ where: { sourceId: d.id } })).toBe(0);
    const r = await postVoucher(maker.auth, d.id, {}, meta);
    expect(r).toMatchObject({ status: "POSTED" });
    if (r.status === "POSTED") expect(r.voucherNo).toMatch(/^RV-\d{4}-0{5}1$/);
    expect((await accountBalance(prisma, acc.cash)).toFixed(2)).toBe("101500.00");
  });

  it("refuses AR / AP / 3900 outside a journal voucher (D9, C3) and restricted accounts everywhere (D10, C3)", async () => {
    await expect(draft("RECEIPT", [line(acc.cash, "10"), line(acc.ar, "0", "10", { customerId })])).rejects.toThrow(/only in a journal voucher/);
    await expect(draft("PAYMENT", [line(acc.obe, "10"), line(acc.cash, "0", "10")])).rejects.toThrow(/only in a journal voucher/);
    await expect(draft("JOURNAL", [line(acc.inv, "10"), line(acc.capital, "0", "10")])).rejects.toThrow(/cannot be used in vouchers/);
    await expect(draft("RECEIPT", [line(acc.rent, "10"), line(acc.other, "0", "10")])).rejects.toThrow(/exactly one cash/);
    await expect(draft("PAYMENT", [line(acc.rent, "10"), line(acc.cash, "0", "5"), line(acc.bank, "0", "5")])).rejects.toThrow(/exactly one cash/);
    await expect(draft("CONTRA", [line(acc.bank, "10"), line(acc.rent, "0", "10")])).rejects.toThrow(/between cash, bank and mobile/);
    await expect(draft("CONTRA", [line(acc.cash, "10"), line(acc.cash, "0", "10")])).rejects.toThrow(/both sides/);
    await expect(draft("JOURNAL", [line(acc.ar, "10"), line(acc.other, "0", "10")])).rejects.toThrow(/Select the customer/);
    await expect(draft("JOURNAL", [line(acc.rent, "10", "0", { customerId }), line(acc.other, "0", "10")])).rejects.toThrow(/only on an Accounts Receivable line/);
    await expect(draft("JOURNAL", [line(acc.rent, "10", "10"), line(acc.other, "0", "10")])).rejects.toThrow(/either a debit or a credit/);
  });

  it("applies the overdraw policy to payments and contra transfers", async () => {
    const pv = await draft("PAYMENT", [line(acc.rent, "999999"), line(acc.cash, "0", "999999")]);
    await expect(postVoucher(maker.auth, pv.id, {}, meta)).rejects.toThrow(/Not enough money in Cash in Hand/);
    const cv = await draft("CONTRA", [line(acc.cash, "10"), line(acc.bank, "0", "10")]);
    await expect(postVoucher(maker.auth, cv.id, {}, meta)).rejects.toThrow(/Not enough money in Test Bank/);
    const ok = await draft("CONTRA", [line(acc.bank, "20000"), line(acc.cash, "0", "20000")]);
    expect((await postVoucher(maker.auth, ok.id, {}, meta)).status).toBe("POSTED");
    expect((await accountBalance(prisma, acc.bank)).toFixed(2)).toBe("20000.00");
  });

  it("saves unbalanced drafts but posts only balanced ones; drafts can be edited and deleted", async () => {
    const d = await draft("JOURNAL", [line(acc.rent, "100"), line(acc.other, "0", "90")]);
    await expect(postVoucher(maker.auth, d.id, {}, meta)).rejects.toThrow(/must be equal/);
    await updateVoucher(maker.auth, d.id, { type: "JOURNAL", date: D8, narration: "Fixed", lines: [line(acc.rent, "100"), line(acc.other, "0", "100")] }, meta);
    expect((await getVoucher(d.id)).balanced).toBe(true);
    await deleteVoucher(maker.auth, d.id, meta);
    expect(await prisma.voucher.findUnique({ where: { id: d.id } })).toBeNull();
  });

  it("posts a JV with a customer on AR and moves the customer's balance", async () => {
    const d = await draft("JOURNAL", [line(acc.ar, "700", "0", { customerId }), line(acc.other, "0", "700")]);
    const r = await postVoucher(maker.auth, d.id, {}, meta);
    if (r.status !== "POSTED") throw new Error("expected posted");
    expect(r.voucherNo).toMatch(/^JV-/);
    expect((await customerBalance(prisma, customerId)).toFixed(2)).toBe("700.00");
    const v = await prisma.voucher.findUniqueOrThrow({ where: { id: d.id } });
    await expect(prisma.voucher.update({ where: { id: d.id }, data: { narration: "x" } })).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(deleteVoucher(maker.auth, d.id, meta)).rejects.toThrow(/Only a draft/);
    expect(v.postedById).toBe(maker.user.id);
  });

  it("needs accounting CREATE (Manager cannot)", async () => {
    const manager = await userWithRole("MANAGER");
    const res = await call(voucherPost, "/api/v1/vouchers", manager, { method: "POST", body: { type: "RECEIPT", date: D8, narration: "x", lines: [line(acc.cash, "1"), line(acc.other, "0", "1")] } });
    expect(res.status).toBe(403);
  });
});

describe("journal voucher approval (D1, C1, C2)", () => {
  it("posts a JV of exactly ৳50,000 directly; above it, waits for another user's approval", async () => {
    const at = await draft("JOURNAL", [line(acc.rent, "50000"), line(acc.capital, "0", "50000")]);
    expect((await postVoucher(maker.auth, at.id, {}, meta)).status).toBe("POSTED");

    const big = await draft("JOURNAL", [line(acc.rent, "50000.01"), line(acc.capital, "0", "50000.01")]);
    const r = await postVoucher(maker.auth, big.id, {}, meta);
    expect(r.status).toBe("PENDING_APPROVAL");
    if (r.status !== "PENDING_APPROVAL") return;
    await expect(updateVoucher(maker.auth, big.id, { type: "JOURNAL", date: D8, narration: "x", lines: [line(acc.rent, "1"), line(acc.capital, "0", "1")] }, meta)).rejects.toThrow(/Only a draft/);
    await expect(postVoucher(maker.auth, big.id, {}, meta)).rejects.toThrow(/waiting for approval/);
    await expect(decide(maker.auth, r.approvalId, "APPROVED", null, meta)).rejects.toThrow(/another user/);
    const manager = await userWithRole("MANAGER");
    await expect(decide(manager.auth, r.approvalId, "APPROVED", null, meta)).rejects.toThrow(/accounting approve/);
    await decide(checker.auth, r.approvalId, "APPROVED", "Checked", meta);
    const v = await getVoucher(big.id);
    expect(v).toMatchObject({ status: "POSTED", approvalRequestId: r.approvalId, approvedById: checker.user.id, submittedById: maker.user.id, postedById: checker.user.id });
    expect(v.voucherNo).toMatch(/^JV-/);
  });

  it("any JV on Opening Balance Equity needs approval; a rejection returns it to draft", async () => {
    const d = await draft("JOURNAL", [line(acc.rent, "10"), line(acc.obe, "0", "10")], "Opening fixed asset");
    const r = await postVoucher(maker.auth, d.id, {}, meta);
    if (r.status !== "PENDING_APPROVAL") throw new Error("expected approval");
    expect(r.why).toMatch(/Opening Balance Equity/);
    await decide(checker.auth, r.approvalId, "REJECTED", "Wrong account", meta);
    const v = await getVoucher(d.id);
    expect(v.status).toBe("DRAFT");
    expect(v.approvals.map((a) => a.status)).toEqual(["REJECTED"]);
    await deleteVoucher(maker.auth, d.id, meta);
  });
});

describe("voucher reversal (D7)", () => {
  it("reverses a small voucher at once and a large one only with approval", async () => {
    const small = await draft("RECEIPT", [line(acc.cash, "300"), line(acc.other, "0", "300")]);
    await postVoucher(maker.auth, small.id, {}, meta);
    expect(await reverseDocument(maker.auth, "Voucher", small.id, { reason: "Duplicate" }, meta)).toMatchObject({ status: "REVERSED", date: D8 });
    expect((await getVoucher(small.id)).status).toBe("REVERSED");

    const big = await draft("RECEIPT", [line(acc.cash, "60000"), line(acc.other, "0", "60000")]);
    await postVoucher(maker.auth, big.id, {}, meta);
    const r = await reverseDocument(maker.auth, "Voucher", big.id, { reason: "Wrong amount" }, meta);
    if (r.status !== "PENDING_APPROVAL") throw new Error("expected approval");
    await decide(checker.auth, r.approvalId, "APPROVED", null, meta);
    const v = await getVoucher(big.id);
    expect(v).toMatchObject({ status: "REVERSED", reversalApprovalId: r.approvalId });
  });
});

describe("db:verify on these books (Step 10)", () => {
  it("passes every integrity check, Phase 4 checks included", async () => {
    const results = await runChecks(process.env.DATABASE_URL!);
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });
});
