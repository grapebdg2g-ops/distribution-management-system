/**
 * Phase 5 Step 10a (OD-36, OD-38, OD-39; docs/PHASE5_STEP10A_PLAN.md): reversal of a commission payment through a
 * separate document — threshold model, recorder rule on both paths, inactive rep, D8 date, closed year, audit,
 * self-service, database guards and the db:verify checks.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma, withTx, type Tx } from "@/server/db";
import { ownerDb } from "../owner-db";
import { createRep, setRepUser, updateRep } from "@/server/modules/sr/service";
import { setCustomerRep } from "@/server/modules/sr/assignments";
import { createCustomer } from "@/server/modules/customers/service";
import { createSale, postSale } from "@/server/modules/sales/service";
import { createCollection } from "@/server/modules/sales/collections";
import { calculateStatement, createRule, getStatement, listCommissionPayments, payCommission, submitStatement } from "@/server/modules/sr/commission";
import { reverseCommissionPayment } from "@/server/modules/sr/commission-reversals";
import { repBalance } from "@/server/modules/sr/ledger";
import { decide } from "@/server/modules/approvals/decide";
import { lockPeriod, requestClose } from "@/server/modules/accounting/period";
import { reverseJournal } from "@/server/posting/journal";
import { runChecks } from "../../scripts/verify-ledgers";
import { fundAccount, freshDb, makeSellable, meta, receiveStock, superAdmin, TODAY, userWithCustomRole, userWithRole } from "../helpers";
import { call as rawCall } from "../http";
import { todayISO } from "@/lib/dates";
import type { AuthContext } from "@/server/auth/session";
import { POST as reversePost } from "@/app/api/v1/commission-payments/[id]/reverse/route";
import { GET as payListGet } from "@/app/api/v1/commission-payments/route";

type Who = { user: { id: string }; auth: AuthContext; token: string; csrf: string };

let keyN = 0;
const api = (who: Who, id: string, body: unknown) => rawCall(reversePost, `/api/v1/commission-payments/${id}/reverse`, who, { method: "POST", params: { id }, body, idempotencyKey: `cpr-${Date.now()}-${++keyN}` });
const fail = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as Error).message; } throw new Error("expected a refusal"); };
const REASON = { reason: "Paid to the wrong SR" };
const CHECK = "Commission payment reversals: mirror journal";

let admin: AuthContext;
let cashId: string;
let kamal: { id: string };
let store: { id: string };
let recorder: Who; // Accountant: records the payments
let second: Who; // Accountant
let third: Who; // Accountant
let statementId: string;

const owed = async (repId = kamal.id) => (await repBalance(prisma, repId, "COMMISSION_PAYABLE")).toFixed(2);
const cashBalance = async () => (await prisma.$queryRaw<{ b: string }[]>`
  SELECT SUM(l."debit" - l."credit")::text b FROM "journal_entry_lines" l JOIN "accounts" a ON a."coaId" = l."accountId" WHERE a."id" = ${cashId}`)[0].b;
const setThreshold = (v: string) => prisma.systemSetting.upsert({ where: { key: "posting.journalApprovalThreshold" }, update: { value: v }, create: { key: "posting.journalApprovalThreshold", value: v, group: "BUSINESS" } });
const pay = (amount: string, date = TODAY, who = recorder) => payCommission(who.auth, { date, repId: kamal.id, moneyAccountId: cashId, amount }, meta);
const payment = (id: string) => prisma.commissionPayment.findUniqueOrThrow({ where: { id }, include: { journalEntry: { include: { lines: { orderBy: { lineNo: "asc" } } } } } });
const audits = (id: string, action: string) => prisma.auditLog.count({ where: { entity: "CommissionPayment", entityId: id, action } });
const pendingOf = (id: string) => prisma.approvalRequest.findFirstOrThrow({ where: { type: "COMMISSION_PAYMENT_REVERSAL", entityId: id, status: "PENDING" } });
const earn = async (stockDate: string, saleDate: string, month: string, qty: string) => {
  const p = await makeSellable({ name: `Soap ${month}`, wholesale: "100", retail: "110" });
  await receiveStock(p.id, qty, "80", stockDate);
  const s = await createSale(admin, { date: saleDate, customerId: store.id, channel: "WHOLESALE", items: [{ productId: p.id, qty }] }, meta);
  await postSale(admin, s.id, {}, meta);
  await createCollection(admin, { date: saleDate, customerId: store.id, moneyAccountId: cashId, amount: (Number(qty) * 100).toFixed(2) }, meta);
  const c = await calculateStatement(recorder.auth, { repId: kamal.id, month }, meta);
  const sub = await submitStatement(recorder.auth, c.id, meta);
  await decide(second.auth, sub.approvalId, "APPROVED", null, meta);
  return c.id;
};

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cashId, "100000");
  kamal = await createRep(admin, { name: "Kamal", type: "SR", mobile: "01911000001" }, meta);
  store = await createCustomer(admin, { name: "Rahim Store", mobile: "01811000001", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "1000000" }, meta);
  await setCustomerRep(admin, store.id, { repId: kamal.id, reason: "Route 1" }, meta);
  recorder = await userWithRole("ACCOUNTANT");
  second = await userWithRole("ACCOUNTANT");
  third = await userWithRole("ACCOUNTANT");
  await createRule(admin, { repType: "SR", rate: "2", effectiveFrom: "2026-05-01" }, meta);
  statementId = await earn("2026-10-01", "2026-10-05", "2026-10", "50"); // ৳5,000 collected → ৳100 owed
});

describe("direct reversal at or below the approval limit", () => {
  it("a separate document mirrors the journal; the payment never changes; the right payment follows", async () => {
    await setThreshold("60");
    const cash0 = await cashBalance();
    const p = await pay("60"); // = limit: direct
    const before = await payment(p.id);
    const st0 = await getStatement(statementId);
    expect(await owed()).toBe("40.00");

    expect(await fail(reverseCommissionPayment(recorder.auth, p.id, REASON, meta))).toMatch(/You recorded CMP-.*another user must reverse it/);
    expect(await audits(p.id, "REVERSE_REFUSED")).toBe(1);
    expect((await api(second, p.id, { reason: "x" })).status).toBe(422);

    const res = await api(second, p.id, REASON);
    expect(res.status).toBe(200);
    const out = res.json.data as { status: string; reversalNo: string; date: string };
    expect(out).toMatchObject({ status: "REVERSED", date: TODAY });
    expect(out.reversalNo).toMatch(/^CPR-/);
    expect([await owed(), await cashBalance()]).toEqual(["100.00", cash0]);

    const row = await prisma.commissionPaymentReversal.findUniqueOrThrow({ where: { paymentId: p.id }, include: { journalEntry: { include: { lines: { orderBy: { lineNo: "asc" } } } } } });
    expect(row).toMatchObject({ reason: REASON.reason, createdById: second.user.id, approvalId: null });
    expect(row.journalEntry).toMatchObject({ source: "REVERSAL", reversalOfId: before.journalEntryId });
    const side = (l: { accountId: string; debit: unknown; credit: unknown; salesRepId: string | null }) => [l.accountId, String(l.debit), String(l.credit), l.salesRepId];
    expect(row.journalEntry.lines.map(side)).toEqual(before.journalEntry.lines.map((l) => side({ ...l, debit: l.credit, credit: l.debit })));
    const after = await payment(p.id);
    expect({ ...after, journalEntry: null }).toEqual({ ...before, journalEntry: null });
    expect(after.journalEntry.lines).toEqual(before.journalEntry.lines);
    expect(after.journalEntry.status).toBe("REVERSED");
    expect(await getStatement(statementId)).toEqual(st0);

    const log = await prisma.auditLog.findFirstOrThrow({ where: { entity: "CommissionPayment", entityId: p.id, action: "REVERSE" } });
    expect(log.after).toMatchObject({ no: p.paymentNo, path: "direct", recorderId: recorder.user.id, reason: REASON.reason, authorization: { threshold: "60.00", permissions: { "sr:APPROVE": true, "accounting:APPROVE": true } } });

    // Once only; then the right payment is recorded.
    expect(await fail(reverseCommissionPayment(third.auth, p.id, REASON, meta))).toMatch(/already reversed by CPR-/);
    await pay("50");
    expect(await owed()).toBe("50.00");
    const list = (await listCommissionPayments({ page: 1, pageSize: 20 } as never)).rows.find((r) => r.id === p.id)!;
    expect(list).toMatchObject({ reversalPending: false, reversal: { reversalNo: out.reversalNo } });
    expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
  });

  it("needs sr:APPROVE and accounting:APPROVE; a self-service login is refused and sees the reversal of its own payment", async () => {
    const p = await pay("20");
    const srOnly = await userWithCustomRole("CPR_SR", [["sr", "VIEW"], ["sr", "APPROVE"]]);
    const accOnly = await userWithCustomRole("CPR_ACC", [["sr", "VIEW"], ["accounting", "APPROVE"]]);
    for (const who of [srOnly, accOnly, await userWithRole("MANAGER"), await userWithRole("SALES_MANAGER")]) expect((await api(who, p.id, REASON)).status).toBe(403);
    const me = await userWithCustomRole("CPR_SELF", [["sr", "VIEW"], ["sr", "APPROVE"], ["accounting", "APPROVE"]]);
    await setRepUser(admin, kamal.id, { userId: me.user.id }, meta);
    expect((await api(me, p.id, REASON)).status).toBe(403);
    expect(await prisma.commissionPaymentReversal.count()).toBe(0);
    await reverseCommissionPayment(second.auth, p.id, REASON, meta);
    const seen = await rawCall(payListGet, "/api/v1/commission-payments", me);
    expect(seen.status).toBe(200);
    expect(JSON.stringify(seen.json.data)).toMatch(/CPR-/);
  });

  it("concurrent reversals: only one succeeds", async () => {
    const p = await pay("20");
    const results = await Promise.allSettled([second, third, second].map((u) => reverseCommissionPayment(u.auth, p.id, REASON, meta)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect([await prisma.commissionPaymentReversal.count(), await owed()]).toEqual([1, "100.00"]);
  });

  it("OD-39: refused while the rep is inactive (service and database); allowed once reactivated", async () => {
    const p = await pay("100"); // nothing owed any more: the rep can be deactivated
    await setCustomerRep(admin, store.id, { repId: null, reason: "Rep leaves" }, meta);
    const edit = (status: string) => updateRep(admin, kamal.id, { name: "Kamal", type: "SR", mobile: "01911000001", status, ...(status === "INACTIVE" ? { exitDate: TODAY } : {}) }, meta);
    await edit("INACTIVE");
    expect(await fail(reverseCommissionPayment(second.auth, p.id, REASON, meta))).toMatch(/inactive; reactivate/);
    expect(await fail(rawReverse(p.id, second.user.id))).toMatch(/SR\/DSR is inactive/);
    await edit("ACTIVE");
    await reverseCommissionPayment(second.auth, p.id, REASON, meta);
    expect(await owed()).toBe("100.00");
  });

  it("D8: a locked period dates the reversal today; the payment keeps its date", async () => {
    const p = await pay("20", "2026-12-01");
    const fy = await prisma.financialYear.findFirstOrThrow({ where: { isCurrent: true } });
    await lockPeriod(admin, fy.id, { lockedThrough: "2026-12-05" }, meta);
    expect(await reverseCommissionPayment(second.auth, p.id, REASON, meta)).toMatchObject({ date: todayISO() });
    expect((await payment(p.id)).date.toISOString().slice(0, 10)).toBe("2026-12-01");
  });

  it("a payment of a closed financial year is not reversed", async () => {
    const [d0, d1] = ["2025-07-01", "2026-06-30"].map((x) => new Date(`${x}T00:00:00.000Z`));
    const fy = await prisma.financialYear.create({ data: { name: "FY 2025-26 (10a test)", startDate: d0, endDate: d1 } });
    // Another rep: a statement of an earlier month cannot follow October's.
    kamal = await createRep(admin, { name: "Jamal", type: "SR", mobile: "01911000009" }, meta);
    await setCustomerRep(admin, store.id, { repId: kamal.id, reason: "Route change" }, meta);
    await earn("2026-05-01", "2026-05-05", "2026-05", "50");
    const p = await pay("20", "2026-06-10");
    await lockPeriod(admin, fy.id, { lockedThrough: "2026-06-30" }, meta);
    const c = await requestClose((await userWithRole("ADMIN")).auth, fy.id, { reason: "Year end (10a test)" }, meta);
    await decide(admin, c.approvalId, "APPROVED", "Closed", meta);
    expect(await fail(reverseCommissionPayment(second.auth, p.id, REASON, meta))).toMatch(/closed; it cannot be reversed/);
    expect([await prisma.commissionPaymentReversal.count(), await owed()]).toEqual([0, "80.00"]);
  });
});

describe("above the approval limit: a request (OD-38)", () => {
  it("+0.01 needs a request; the recorder may ask but nobody decides their own request or their own payment", async () => {
    await setThreshold("60");
    const p = await pay("60.01");
    const asked = await reverseCommissionPayment(recorder.auth, p.id, REASON, meta); // the recorder may ask
    expect(asked).toMatchObject({ status: "PENDING_APPROVAL", threshold: "60.00" });
    expect(await owed()).toBe("39.99");
    expect(await fail(reverseCommissionPayment(third.auth, p.id, REASON, meta))).toMatch(/already waiting for approval/);
    const r1 = await pendingOf(p.id);
    expect(await fail(decide(recorder.auth, r1.id, "APPROVED", null, meta))).toMatch(/your own request/);
    expect(await fail(decide(second.auth, r1.id, "REJECTED", "", meta))).toMatch(/reason for the rejection/i);
    await decide(second.auth, r1.id, "REJECTED", "Payment was right", meta);
    expect([await owed(), await audits(p.id, "REVERSE_REJECTED"), await prisma.commissionPaymentReversal.count()]).toEqual(["39.99", 1, 0]);

    // Asked by somebody else: the recorder still never decides (service and database); a third user does.
    await reverseCommissionPayment(third.auth, p.id, REASON, meta);
    const r2 = await pendingOf(p.id);
    expect(await fail(decide(recorder.auth, r2.id, "APPROVED", null, meta))).toMatch(/You recorded this commission payment/);
    expect(await fail(decide(recorder.auth, r2.id, "REJECTED", "No", meta))).toMatch(/You recorded this commission payment/);
    expect(await fail(withTx((tx) => tx.$executeRaw`UPDATE "approval_requests" SET "status" = 'APPROVED', "decidedById" = ${recorder.user.id}, "decidedAt" = now() WHERE "id" = ${r2.id}`)))
      .toMatch(/allowed to decide COMMISSION_PAYMENT_REVERSAL/);
    const may = async (u: Who, entity = "CommissionPayment") => (await prisma.$queryRaw<{ ok: boolean }[]>`SELECT dms_may_decide(${u.user.id}, 'COMMISSION_PAYMENT_REVERSAL', ${entity}, ${p.id}) ok`)[0].ok;
    expect([await may(recorder), await may(second), await may(second, "Doc")]).toEqual([false, true, false]);

    await decide(second.auth, r2.id, "APPROVED", null, meta);
    const rev = await prisma.commissionPaymentReversal.findUniqueOrThrow({ where: { paymentId: p.id }, include: { journalEntry: true } });
    expect(rev).toMatchObject({ approvalId: r2.id, createdById: second.user.id, reason: REASON.reason, journalEntry: { approvalRequestId: r2.id } });
    expect([await owed(), await audits(p.id, "REVERSE_REQUESTED"), await audits(p.id, "REVERSE")]).toEqual(["100.00", 2, 1]);
    expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
  });
});

/** The reversal written past the service, as a holder of the write key could. */
const rawReverse = (id: string, by: string, o: { approvalId?: string; before?: (tx: Tx, je: string) => Promise<unknown> } = {}) => withTx(async (tx) => {
  const p = await tx.commissionPayment.findUniqueOrThrow({ where: { id } });
  const je = await reverseJournal(tx, p.journalEntryId, { date: TODAY, reason: "raw", userId: by, approvalRequestId: o.approvalId ?? null });
  await o.before?.(tx, je.id);
  await tx.$executeRaw`INSERT INTO "commission_payment_reversals" ("id","reversalNo","date","paymentId","reason","approvalId","createdById","journalEntryId")
    VALUES (${"raw-" + je.id}, ${"X-" + je.id}, ${TODAY}::date, ${id}, 'forged reversal', ${o.approvalId ?? null}, ${by}, ${je.id})`;
});

describe("database guards (direct SQL)", () => {
  it("refuses unlinked, unapproved, foreign or edited reversals; a statement's journal is still never reversed", async () => {
    await setThreshold("30");
    const small = await pay("20");
    const other = await pay("10");
    const big = await pay("40");
    const je = async (id: string) => (await payment(id)).journalEntryId;
    const viewer = await userWithCustomRole("CPR_VIEW", [["sr", "VIEW"]]);

    expect(await fail(withTx(async (tx) => reverseJournal(tx, await je(small.id), { date: TODAY, reason: "raw", userId: second.user.id })))).toMatch(/only through its own reversal document/);
    const st = await getStatement(statementId);
    expect(await fail(withTx((tx) => reverseJournal(tx, st.journalEntry!.id, { date: TODAY, reason: "raw", userId: second.user.id })))).toMatch(/statement journal is never reversed/);
    expect(await fail(rawReverse(small.id, recorder.user.id))).toMatch(/DMS_COMMISSION_RECORDER/);
    expect(await fail(rawReverse(small.id, viewer.user.id))).toMatch(/needs sr:APPROVE and accounting:APPROVE/);
    expect(await fail(rawReverse(big.id, second.user.id))).toMatch(/needs an independent approval/);
    // The reversal journal of another payment; the payment's own journal.
    expect(await fail(withTx(async (tx) => {
      const e = await reverseJournal(tx, await je(other.id), { date: TODAY, reason: "raw", userId: second.user.id });
      await tx.$executeRaw`INSERT INTO "commission_payment_reversals" ("id","reversalNo","date","paymentId","reason","createdById","journalEntryId") VALUES ('w1','W-1',${TODAY}::date,${small.id},'forged reversal',${second.user.id},${e.id})`;
    }))).toMatch(/reversal of its own journal/);
    expect(await fail(withTx(async (tx) => tx.$executeRaw`INSERT INTO "commission_payment_reversals" ("id","reversalNo","date","paymentId","reason","createdById","journalEntryId") VALUES ('w2','W-2',${TODAY}::date,${small.id},'forged reversal',${second.user.id},${await je(small.id)})`))).toMatch(/reversal of its own journal/);
    // The mirror tampered with: a REVERSAL entry whose lines go to another account.
    expect(await fail(withTx(async (tx) => {
      const p = await tx.commissionPayment.findUniqueOrThrow({ where: { id: small.id } });
      const { postJournal } = await import("@/server/posting/journal");
      const e = await postJournal(tx, { date: TODAY, source: "REVERSAL", sourceId: p.journalEntryId, narration: "forged mirror", userId: second.user.id, reversalOfId: p.journalEntryId,
        lines: [{ account: { key: "CAPITAL" }, debit: "20" }, { account: { key: "COMMISSION_PAYABLE" }, credit: "20", salesRepId: kamal.id }] });
      await tx.journalEntry.update({ where: { id: p.journalEntryId }, data: { status: "REVERSED" } });
      await tx.$executeRaw`INSERT INTO "commission_payment_reversals" ("id","reversalNo","date","paymentId","reason","createdById","journalEntryId") VALUES ('w3','W-3',${TODAY}::date,${small.id},'forged reversal',${second.user.id},${e.id})`;
      // Ask this document's own guard first: since Phase 6 Step 2a the general mirror check would answer before it.
      await tx.$executeRaw`SET CONSTRAINTS "commission_payment_reversals_journal" IMMEDIATE`;
    }))).toMatch(/is Dr the payment's money account/);

    // A request approved for the big payment cannot be used for another one.
    await reverseCommissionPayment(third.auth, big.id, REASON, meta);
    const req = await pendingOf(big.id);
    expect(await fail(rawReverse(big.id, second.user.id, { approvalId: req.id }))).toMatch(/no approved request|DMS_/); // still pending
    await decide(second.auth, req.id, "APPROVED", null, meta);
    expect(await fail(rawReverse(small.id, second.user.id, { approvalId: req.id }))).toMatch(/no approved request|DMS_|[Uu]nique/);
    expect(await prisma.commissionPaymentReversal.count()).toBe(1);
    expect((await prisma.journalEntry.findUniqueOrThrow({ where: { id: await je(small.id) } })).status).toBe("POSTED");

    const rev = await prisma.commissionPaymentReversal.findUniqueOrThrow({ where: { paymentId: big.id } });
    expect(await fail(prisma.$executeRaw`UPDATE "commission_payment_reversals" SET "reason" = 'changed reason' WHERE "id" = ${rev.id}`)).toMatch(/never changed or deleted/);
    expect(await fail(ownerDb.$executeRaw`DELETE FROM "commission_payment_reversals" WHERE "id" = ${rev.id}`)).toMatch(/never changed or deleted/);
    expect(await fail(ownerDb.$executeRawUnsafe(`TRUNCATE "commission_payment_reversals"`))).toMatch(/truncate/i);
    expect(await fail(prisma.$executeRaw`UPDATE "commission_payments" SET "amount" = 1 WHERE "id" = ${big.id}`)).toMatch(/never changed or deleted/);
  });
});

describe("db:verify", () => {
  it("names each kind of damage done with the guards switched off", async () => {
    await setThreshold("30");
    const p = await pay("20");
    await reverseCommissionPayment(second.auth, p.id, REASON, meta);
    const rev = await prisma.commissionPaymentReversal.findUniqueOrThrow({ where: { paymentId: p.id } });
    const off = (table: string, ...sql: string[]) => ownerDb.$transaction([`ALTER TABLE "${table}" DISABLE TRIGGER USER`, ...sql, `ALTER TABLE "${table}" ENABLE TRIGGER USER`].map((q) => ownerDb.$executeRawUnsafe(q)));
    const bad = async () => (await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok);
    const T = "commission_payment_reversals";

    await off(T, `UPDATE "${T}" SET "createdById" = '${recorder.user.id}' WHERE "id" = '${rev.id}'`);
    let b = await bad();
    expect(b.map((r) => r.name)).toEqual([expect.stringContaining(CHECK)]);
    expect(b[0].problems).toEqual([`${rev.reversalNo}: reversed by the user who recorded the payment`]);
    await off(T, `UPDATE "${T}" SET "createdById" = '${second.user.id}', "date" = '2026-12-02' WHERE "id" = '${rev.id}'`);
    b = await bad();
    expect(b[0].problems[0]).toMatch(/its journal is not the reversal/);
    await off(T, `UPDATE "${T}" SET "date" = '${rev.date.toISOString().slice(0, 10)}', "approvalId" = 'nothing' WHERE "id" = '${rev.id}'`);
    expect((await bad())[0].problems[0]).toMatch(/names another approval/);
    await off(T, `UPDATE "${T}" SET "approvalId" = NULL WHERE "id" = '${rev.id}'`);
    await setThreshold("10");
    expect((await bad())[0].problems[0]).toMatch(/above the limit without an approval request/);
    await setThreshold("30");
    expect(await bad()).toEqual([]);

    // A guard switched off; then the document gone, which the payment, the payable and the statement checks notice.
    await ownerDb.$executeRawUnsafe(`ALTER TABLE "${T}" DISABLE TRIGGER "commission_payment_reversals_guard"`);
    expect((await bad())[0].problems).toEqual([`trigger commission_payment_reversals_guard on ${T} is missing or disabled`]);
    await ownerDb.$executeRawUnsafe(`ALTER TABLE "${T}" ENABLE TRIGGER "commission_payment_reversals_guard"`);
    await off(T, `DELETE FROM "${T}" WHERE "id" = '${rev.id}'`);
    expect((await bad()).map((r) => r.name)).toEqual([expect.stringContaining("Every commission payment has one matching journal"), expect.stringContaining("Commission Payable (2300) per SR / DSR")]);
  });
});
