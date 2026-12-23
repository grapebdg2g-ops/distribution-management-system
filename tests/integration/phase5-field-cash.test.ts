/**
 * Phase 5 Step 3 (docs/PHASE5_PLAN.md M2): field collections (B3, C2, D1, D3, E2), SR/DSR deposits (C3, D2),
 * reversals with the Phase 4 threshold model (E1, F1, O1), shortage write-offs and commission offsets (B3), the
 * SR/DSR Receivable floor, the rep statement and self-service scoping — in the services, the API and the database.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { ownerDb } from "../owner-db";
import { createRep, setRepUser } from "@/server/modules/sr/service";
import { setCustomerRep } from "@/server/modules/sr/assignments";
import { createCustomer } from "@/server/modules/customers/service";
import { createSale, postSale } from "@/server/modules/sales/service";
import { createCollection, reverseCollection } from "@/server/modules/sales/collections";
import { cancelFieldCollection, createFieldCollection, postFieldCollection, reverseFieldCollection } from "@/server/modules/sr/field-collections";
import { createDeposit, reverseDeposit } from "@/server/modules/sr/deposits";
import { requestAdjustment } from "@/server/modules/sr/adjustments";
import { repBalance } from "@/server/modules/sr/ledger";
import { decide } from "@/server/modules/approvals/decide";
import { postJournal } from "@/server/posting/journal";
import { fundAccount, freshDb, makeSellable, meta, receiveStock, superAdmin, TODAY, userWithCustomRole, userWithRole } from "../helpers";
import { call as rawCall } from "../http";
import type { AuthContext } from "@/server/auth/session";
import { GET as fcListGet, POST as fcPost } from "@/app/api/v1/field-collections/route";
import { GET as fcGet } from "@/app/api/v1/field-collections/[id]/route";
import { POST as fcPostPost } from "@/app/api/v1/field-collections/[id]/post/route";
import { POST as fcCancelPost } from "@/app/api/v1/field-collections/[id]/cancel/route";
import { POST as fcReversePost } from "@/app/api/v1/field-collections/[id]/reverse/route";
import { GET as depListGet, POST as depPost } from "@/app/api/v1/sr-deposits/route";
import { GET as depGet } from "@/app/api/v1/sr-deposits/[id]/route";
import { GET as woListGet, POST as woPost } from "@/app/api/v1/sr-write-offs/route";
import { GET as statementGet } from "@/app/api/v1/sr/[id]/statement/route";
import { GET as collectionStateGet } from "@/app/api/v1/customers/[id]/collection-state/route";
import { POST as collectionsPost } from "@/app/api/v1/collections/route";

let keyN = 0;
/** Every write route here is idempotent, so each call carries a fresh Idempotency-Key. */
const call: typeof rawCall = (route, path, who, o = {}) => rawCall(route, path, who, o.method && o.method !== "GET" ? { idempotencyKey: `k-${Date.now()}-${++keyN}`, ...o } : o);

type Who = { user: { id: string }; auth: AuthContext; token: string; csrf: string };

let admin: AuthContext;
let soap: { id: string };
let cashId: string;
let kamal: { id: string };
let nasir: { id: string };
let rahim: { id: string };
let karim: { id: string };
let entry: Who; // field_collections:CREATE + sr:VIEW (office entry clerk)
let poster: Who; // Accountant: sr:POST, sr:APPROVE, accounting:APPROVE
let checker: Who; // a second Accountant
let third: Who; // a third Accountant

const fail = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as Error).message; } throw new Error("expected a refusal"); };
const cust = (name: string, mobile: string) => createCustomer(admin, { name, mobile, type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "1000000" }, meta);
const creditInvoice = async (customerId: string, qty = "1") => {
  const s = await createSale(admin, { date: TODAY, customerId, channel: "WHOLESALE", items: [{ productId: soap.id, qty }] }, meta);
  await postSale(admin, s.id, {}, meta);
  return s;
};
const due = async (saleId: string) => (await prisma.sale.findUniqueOrThrow({ where: { id: saleId } })).paymentStatus;
const held = async (repId: string) => (await repBalance(prisma, repId, "SR_RECEIVABLE")).toFixed(2);
const cashBal = async () => {
  const acc = await prisma.moneyAccount.findUniqueOrThrow({ where: { id: cashId } });
  const [r] = await prisma.$queryRaw<{ b: string }[]>`SELECT COALESCE(SUM("debit" - "credit"), 0)::text AS b FROM "journal_entry_lines" WHERE "accountId" = ${acc.coaId}`;
  return Number(r.b).toFixed(2);
};
const setThreshold = (v: string) => prisma.systemSetting.upsert({ where: { key: "posting.journalApprovalThreshold" }, update: { value: v }, create: { key: "posting.journalApprovalThreshold", value: v, group: "BUSINESS" } });
/** Enter (by the clerk) and post (by the accountant) a field collection. */
const collect = async (customerId: string, amount: string, extra: Record<string, unknown> = {}) => {
  const fc = await createFieldCollection(entry.auth, { date: TODAY, customerId, amount, ...extra }, meta);
  await postFieldCollection(poster.auth, fc.id, meta);
  return fc;
};
const earnCommission = (repId: string, amount: string) => withTx((tx) => postJournal(tx, {
  date: TODAY, source: "COMMISSION", narration: "test commission", userId: admin.user.id,
  lines: [{ account: { key: "COMMISSION_EXPENSE" }, debit: amount, salesRepId: repId }, { account: { key: "COMMISSION_PAYABLE" }, credit: amount, salesRepId: repId }],
}));

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cashId, "10000");
  soap = await makeSellable({ name: "Soap", wholesale: "90", retail: "100" });
  await receiveStock(soap.id, "500", "80");
  kamal = await createRep(admin, { name: "Kamal", type: "SR", mobile: "01911000001" }, meta);
  nasir = await createRep(admin, { name: "Nasir", type: "SR", mobile: "01911000002" }, meta);
  rahim = await cust("Rahim Store", "01811000001");
  karim = await cust("Karim Store", "01811000002");
  await setCustomerRep(admin, rahim.id, { repId: kamal.id, reason: "Route 1" }, meta);
  await setCustomerRep(admin, karim.id, { repId: nasir.id, reason: "Route 2" }, meta);
  entry = await userWithCustomRole("FC_ENTRY", [["sr", "VIEW"], ["field_collections", "CREATE"], ["customers", "VIEW"], ["sales", "VIEW"]]);
  poster = await userWithRole("ACCOUNTANT");
  checker = await userWithRole("ACCOUNTANT");
  third = await userWithRole("ACCOUNTANT");
});

describe("office collections take the customer's active SR / DSR (D3)", () => {
  it("manual rep input is refused; the rep is recorded automatically and enforced by the database", async () => {
    const inv = await creditInvoice(rahim.id);
    expect(await fail(createCollection(admin, { date: TODAY, customerId: rahim.id, moneyAccountId: cashId, amount: "90", collectedByRepId: nasir.id }, meta))).toMatch(/[Vv]alidation|not accepted|automatically/);
    const r = await createCollection(admin, { date: TODAY, customerId: rahim.id, moneyAccountId: cashId, amount: "90", saleIds: [inv.id] }, meta);
    const p = await prisma.salesPayment.findUniqueOrThrow({ where: { id: r.id } });
    expect(p.collectedByRepId).toBe(kamal.id);
    expect(p.moneyAccountId).toBe(cashId);
    // Direct SQL cannot name another rep.
    await expect(prisma.salesPayment.update({ where: { id: p.id }, data: { collectedByRepId: nasir.id } })).rejects.toThrow(/DMS_/);
    const api = await call(collectionsPost, "/api/v1/collections", poster, { method: "POST", body: { date: TODAY, customerId: rahim.id, moneyAccountId: cashId, amount: "10", collectedByRepId: nasir.id } });
    expect(api.status).toBe(422);
  });
});

describe("field collection entry and posting (B3, C2)", () => {
  it("an entry changes nothing; another user posts it: Dr SR/DSR Receivable (rep), Cr the customer; allocation as Phase 3", async () => {
    const inv = await creditInvoice(rahim.id);
    const fc = await createFieldCollection(entry.auth, { date: TODAY, customerId: rahim.id, amount: "90", reference: "Memo 12", saleIds: [inv.id] }, meta);
    expect(fc.status).toBe("PENDING");
    expect(fc.entryNo).toMatch(/^FC/);
    expect(await held(kamal.id)).toBe("0.00");
    expect(await due(inv.id)).toBe("UNPAID");
    expect(await prisma.journalEntry.count({ where: { source: "SR_COLLECTION" } })).toBe(0);

    // C2: the user who entered it cannot post it; a user without sr:POST cannot either.
    const clerkPost = await call(fcPostPost, `/api/v1/field-collections/${fc.id}/post`, entry, { method: "POST", params: { id: fc.id } });
    expect(clerkPost.status).toBe(403);
    const posted = await postFieldCollection(poster.auth, fc.id, meta);
    expect(posted.status).toBe("POSTED");
    expect(await held(kamal.id)).toBe("90.00");
    expect(await due(inv.id)).toBe("PAID");
    const pay = await prisma.salesPayment.findUniqueOrThrow({ where: { id: posted.receiptId }, include: { journalEntry: { include: { lines: { include: { account: true } } } } } });
    expect(pay.moneyAccountId).toBeNull();
    expect(pay.collectedByRepId).toBe(kamal.id);
    expect(pay.journalEntry?.source).toBe("SR_COLLECTION");
    const lines = pay.journalEntry!.lines.map((l) => ({ key: l.account.systemKey, debit: l.debit.toFixed(2), credit: l.credit.toFixed(2), rep: l.salesRepId, cust: l.customerId }));
    expect(lines).toEqual(expect.arrayContaining([
      { key: "SR_RECEIVABLE", debit: "90.00", credit: "0.00", rep: kamal.id, cust: null },
      expect.objectContaining({ key: "AR", credit: "90.00", cust: rahim.id }),
    ]));
    expect(await cashBal()).toBe((10000 - 0).toFixed(2)); // no office cash until deposited
    // A posted entry is neither posted again nor cancelled.
    expect(await fail(postFieldCollection(checker.auth, fc.id, meta))).toMatch(/only a pending one/);
    expect(await fail(cancelFieldCollection(poster.auth, fc.id, { reason: "typo here" }, meta))).toMatch(/only be reversed/);
    // The receipt is a field receipt: the office collection reversal refuses it.
    expect(await fail(reverseCollection(checker.auth, posted.receiptId, { date: TODAY, reason: "wrong path" }, meta))).toMatch(/field collection/);
    const audits = await prisma.auditLog.findMany({ where: { entityId: fc.id }, select: { action: true } });
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["CREATE", "POST"]));
  });

  it("a customer without an SR / DSR, the walk-in customer and closed invoices are refused", async () => {
    const lone = await cust("Lone Store", "01811000009");
    expect(await fail(createFieldCollection(entry.auth, { date: TODAY, customerId: lone.id, amount: "10" }, meta))).toMatch(/no assigned SR/);
    const walkIn = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
    expect(await fail(createFieldCollection(entry.auth, { date: TODAY, customerId: walkIn.id, amount: "10" }, meta))).toMatch(/Walk-in|no assigned SR/);
    const other = await creditInvoice(karim.id);
    expect(await fail(createFieldCollection(entry.auth, { date: TODAY, customerId: rahim.id, amount: "10", saleIds: [other.id] }, meta))).toMatch(/[Vv]alidation|open invoice/);
    expect(await fail(createFieldCollection(entry.auth, { date: TODAY, customerId: rahim.id, amount: "10", entryRepId: nasir.id }, meta))).toMatch(/[Vv]alidation|automatically/);
    expect(await fail(createFieldCollection(entry.auth, { date: TODAY, customerId: rahim.id, amount: "0" }, meta))).toMatch(/[Vv]alidation|greater/);
  });

  it("D1: posting is blocked when the customer's SR / DSR changed after entry; the attempt is audited; cancel and re-enter", async () => {
    const fc = await createFieldCollection(entry.auth, { date: TODAY, customerId: rahim.id, amount: "50" }, meta);
    await setCustomerRep(admin, rahim.id, { repId: nasir.id, reason: "Route change" }, meta);
    const r = await call(fcPostPost, `/api/v1/field-collections/${fc.id}/post`, poster, { method: "POST", params: { id: fc.id } });
    expect(r.status).toBe(422);
    expect(r.json.error?.message).toMatch(/changed/);
    expect((await prisma.fieldCollection.findUniqueOrThrow({ where: { id: fc.id } })).status).toBe("PENDING");
    expect(await prisma.auditLog.count({ where: { entityId: fc.id, action: "POST_BLOCKED" } })).toBe(1);
    // The database refuses it too.
    await expect(prisma.$executeRaw`UPDATE "field_collections" SET "status" = 'POSTED', "postedById" = ${poster.user.id}, "postedAt" = now() WHERE "id" = ${fc.id}`).rejects.toThrow(/DMS_SR_INVALID|DMS_IMMUTABLE/);
    const view = await call(fcGet, `/api/v1/field-collections/${fc.id}`, poster, { params: { id: fc.id } });
    expect((view.json.data as { repChanged: boolean }).repChanged).toBe(true);
    await cancelFieldCollection(poster.auth, fc.id, { reason: "Rep changed, re-enter" }, meta);
    const again = await collect(rahim.id, "50");
    expect((await prisma.fieldCollection.findUniqueOrThrow({ where: { id: again.id } })).entryRepId).toBe(nasir.id);
    expect(await held(nasir.id)).toBe("50.00");
    expect(await held(kamal.id)).toBe("0.00");
  });

  it("E2: the creator or an sr:POST user cancels a pending entry with a reason; nobody else", async () => {
    const fc = await createFieldCollection(entry.auth, { date: TODAY, customerId: rahim.id, amount: "20" }, meta);
    const viewer = await userWithCustomRole("SR_VIEW_ONLY", [["sr", "VIEW"]]);
    expect((await call(fcCancelPost, `/api/v1/field-collections/${fc.id}/cancel`, viewer, { method: "POST", params: { id: fc.id }, body: { reason: "not mine" } })).status).toBe(403);
    expect((await call(fcCancelPost, `/api/v1/field-collections/${fc.id}/cancel`, entry, { method: "POST", params: { id: fc.id }, body: { reason: "" } })).status).toBe(422);
    expect((await call(fcCancelPost, `/api/v1/field-collections/${fc.id}/cancel`, entry, { method: "POST", params: { id: fc.id }, body: { reason: "Entered twice" } })).status).toBe(200);
    const row = await prisma.fieldCollection.findUniqueOrThrow({ where: { id: fc.id } });
    expect(row).toMatchObject({ status: "CANCELLED", cancelReason: "Entered twice", cancelledById: entry.user.id });
    expect(await fail(postFieldCollection(poster.auth, fc.id, meta))).toMatch(/cancelled/);
    // Cancelled is final; the row is never deleted.
    await expect(prisma.$executeRaw`UPDATE "field_collections" SET "status" = 'PENDING' WHERE "id" = ${fc.id}`).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(ownerDb.$executeRaw`DELETE FROM "field_collections" WHERE "id" = ${fc.id}`).rejects.toThrow(/never deleted/);
    const fc2 = await createFieldCollection(entry.auth, { date: TODAY, customerId: rahim.id, amount: "20" }, meta);
    await cancelFieldCollection(poster.auth, fc2.id, { reason: "Wrong customer" }, meta);
  });
});

describe("database guards (direct SQL)", () => {
  it("receipts without a money account, entries not by an entitled user and SR Receivable below zero are refused", async () => {
    const fc = await createFieldCollection(entry.auth, { date: TODAY, customerId: rahim.id, amount: "30" }, meta);
    // A receipt with no money account that is not a field collection.
    await expect(withTx(async (tx) => {
      const je = await postJournal(tx, { date: TODAY, source: "SR_COLLECTION", narration: "forged", userId: admin.user.id,
        lines: [{ account: { key: "SR_RECEIVABLE" }, debit: "30.00", salesRepId: kamal.id }, { account: { key: "AR" }, credit: "30.00", customerId: rahim.id }] });
      await tx.$executeRaw`INSERT INTO "sales_payments" ("id","receiptNo","date","customerId","amount","createdById","collectedByRepId","journalEntryId") VALUES ('sp-x','X-1',${TODAY}::date,${rahim.id},30,${admin.user.id},${kamal.id},${je.id})`;
    })).rejects.toThrow(/without a money account/);
    // An entry inserted as POSTED, or by a user without field_collections:CREATE.
    const viewer = await userWithCustomRole("SR_VIEW_ONLY", [["sr", "VIEW"]]);
    await expect(prisma.$executeRaw`INSERT INTO "field_collections" ("id","entryNo","date","customerId","entryRepId","amount","status","createdById") VALUES ('fc-x','FCX-1',${TODAY}::date,${rahim.id},${kamal.id},10,'POSTED',${entry.user.id})`).rejects.toThrow(/entered as pending/);
    await expect(prisma.$executeRaw`INSERT INTO "field_collections" ("id","entryNo","date","customerId","entryRepId","amount","status","createdById") VALUES ('fc-y','FCX-2',${TODAY}::date,${rahim.id},${kamal.id},10,'PENDING',${viewer.user.id})`).rejects.toThrow(/cannot enter field collections/);
    await expect(prisma.$executeRaw`INSERT INTO "field_collections" ("id","entryNo","date","customerId","entryRepId","amount","status","createdById") VALUES ('fc-z','FCX-3',${TODAY}::date,${rahim.id},${nasir.id},10,'PENDING',${entry.user.id})`).rejects.toThrow(/DMS_SR_INVALID/);
    // The amount of a pending entry cannot be changed by its poster on the way.
    await expect(prisma.$executeRaw`UPDATE "field_collections" SET "amount" = 999 WHERE "id" = ${fc.id}`).rejects.toThrow(/DMS_IMMUTABLE/);
    // SR Receivable may never go below zero.
    await expect(withTx((tx) => postJournal(tx, { date: TODAY, source: "SR_DEPOSIT", narration: "x", userId: admin.user.id,
      lines: [{ account: { key: "CASH" }, debit: "1.00" }, { account: { key: "SR_RECEIVABLE" }, credit: "1.00", salesRepId: kamal.id }] }))).rejects.toThrow(/cannot go below zero/);
    // Deposits only by an sr:POST user, never deleted.
    await collect(rahim.id, "30");
    const d = await createDeposit(poster.auth, { date: TODAY, repId: kamal.id, moneyAccountId: cashId, amount: "30" }, meta);
    await expect(ownerDb.$executeRaw`DELETE FROM "sr_deposits" WHERE "id" = ${d.id}`).rejects.toThrow(/never deleted/);
    await expect(prisma.$executeRaw`UPDATE "sr_deposits" SET "amount" = 1 WHERE "id" = ${d.id}`).rejects.toThrow(/DMS_IMMUTABLE/);
  });
});

describe("deposits (C3, D2)", () => {
  it("a deposit is at most the cash held; Dr the money account, Cr SR Receivable (rep)", async () => {
    await creditInvoice(rahim.id, "2");
    await collect(rahim.id, "180");
    expect(await fail(createDeposit(poster.auth, { date: TODAY, repId: kamal.id, moneyAccountId: cashId, amount: "180.01" }, meta))).toMatch(/holds ৳ ?180/);
    const viewer = await userWithCustomRole("SR_VIEW_ONLY", [["sr", "VIEW"]]);
    expect((await call(depPost, "/api/v1/sr-deposits", viewer, { method: "POST", body: { date: TODAY, repId: kamal.id, moneyAccountId: cashId, amount: "10" } })).status).toBe(403);
    const r = await call(depPost, "/api/v1/sr-deposits", poster, { method: "POST", body: { date: TODAY, repId: kamal.id, moneyAccountId: cashId, amount: "100" } });
    expect(r.status).toBe(200);
    expect((r.json.data as { depositNo: string }).depositNo).toMatch(/^SRD/);
    expect(await held(kamal.id)).toBe("80.00");
    expect(await cashBal()).toBe("10100.00");
  });

  it("concurrent deposits of the full balance: only one succeeds", async () => {
    await creditInvoice(rahim.id);
    await collect(rahim.id, "90");
    const results = await Promise.allSettled([1, 2, 3].map(() => createDeposit(poster.auth, { date: TODAY, repId: kamal.id, moneyAccountId: cashId, amount: "90" }, meta)));
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await held(kamal.id)).toBe("0.00");
  });

  it("reversal up to the threshold: direct, both permissions, never by the poster; above it: an approval request (O1)", async () => {
    await setThreshold("100");
    await creditInvoice(rahim.id, "3");
    await collect(rahim.id, "270");
    const small = await createDeposit(poster.auth, { date: TODAY, repId: kamal.id, moneyAccountId: cashId, amount: "100" }, meta); // == threshold
    const big = await createDeposit(poster.auth, { date: TODAY, repId: kamal.id, moneyAccountId: cashId, amount: "100.01" }, meta); // threshold + 0.01
    // Sales Manager has sr:POST but not sr:APPROVE / accounting:APPROVE.
    const sm = await userWithRole("SALES_MANAGER");
    expect(await fail(reverseDeposit(sm.auth, small.id, { reason: "wrong account" }, meta))).toMatch(/SR approve and the accounting approve/);
    expect(await fail(reverseDeposit(poster.auth, small.id, { reason: "wrong account" }, meta))).toMatch(/D2/);
    expect(await prisma.auditLog.count({ where: { entityId: small.id, action: "REVERSE_REFUSED" } })).toBeGreaterThanOrEqual(1);
    const direct = await reverseDeposit(checker.auth, small.id, { reason: "wrong account" }, meta);
    expect(direct.status).toBe("REVERSED");
    expect(await held(kamal.id)).toBe("169.99");

    // Above the threshold: even the poster may request; the requester cannot decide; the original poster may approve another's request (O1).
    const req = await reverseDeposit(checker.auth, big.id, { reason: "counted twice" }, meta);
    expect(req.status).toBe("PENDING_APPROVAL");
    expect((await prisma.srDeposit.findUniqueOrThrow({ where: { id: big.id } })).status).toBe("POSTED");
    expect(await fail(reverseDeposit(third.auth, big.id, { reason: "again" }, meta))).toMatch(/already waiting/);
    const approvalId = (req as { approvalId: string }).approvalId;
    expect(await fail(decide(checker.auth, approvalId, "APPROVED", null, meta))).toMatch(/own|another/);
    await decide(poster.auth, approvalId, "APPROVED", "ok", meta);
    const after = await prisma.srDeposit.findUniqueOrThrow({ where: { id: big.id } });
    expect(after.status).toBe("REVERSED");
    expect(after.reversalEntryId).not.toBeNull();
    expect(await held(kamal.id)).toBe("270.00");
    expect(await cashBal()).toBe("10000.00");
    // Posted deposits are never deleted; a reversed one stays on record.
    expect(await prisma.srDeposit.count()).toBe(2);
    const view = await call(depGet, `/api/v1/sr-deposits/${big.id}`, poster, { params: { id: big.id } });
    expect((view.json.data as { status: string }).status).toBe("REVERSED");
  });
});

describe("field collection reversal (E1, F1)", () => {
  it("reverses the receipt; never by the poster; refused while the cash is deposited; the invoice is due again", async () => {
    const inv = await creditInvoice(rahim.id);
    const fc = await collect(rahim.id, "90");
    const d = await createDeposit(checker.auth, { date: TODAY, repId: kamal.id, moneyAccountId: cashId, amount: "90" }, meta);
    expect(await fail(reverseFieldCollection(poster.auth, fc.id, { reason: "Customer did not pay" }, meta))).toMatch(/F1/);
    expect(await fail(reverseFieldCollection(checker.auth, fc.id, { reason: "Customer did not pay" }, meta))).toMatch(/holds only ৳ ?0.00/);
    expect(await prisma.auditLog.count({ where: { entityId: fc.id, action: "REVERSE_REFUSED" } })).toBe(2);
    await reverseDeposit(third.auth, d.id, { reason: "deposit belongs to the bad collection" }, meta);
    const api = await call(fcReversePost, `/api/v1/field-collections/${fc.id}/reverse`, checker, { method: "POST", params: { id: fc.id }, body: { reason: "Customer did not pay" } });
    expect(api.status).toBe(200);
    const row = await prisma.fieldCollection.findUniqueOrThrow({ where: { id: fc.id }, include: { payment: true } });
    expect(row.status).toBe("REVERSED");
    expect(row.payment?.status).toBe("REVERSED");
    expect(await due(inv.id)).toBe("UNPAID");
    expect(await held(kamal.id)).toBe("0.00");
    expect(await fail(reverseFieldCollection(third.auth, fc.id, { reason: "again please" }, meta))).toMatch(/already reversed/);
  });

  it("above the threshold the reversal is an approval request decided by another approver", async () => {
    await setThreshold("50");
    await creditInvoice(rahim.id);
    const fc = await collect(rahim.id, "50.01");
    const r = await reverseFieldCollection(poster.auth, fc.id, { reason: "Duplicate memo" }, meta); // the poster may request above the threshold
    expect(r.status).toBe("PENDING_APPROVAL");
    const approvalId = (r as { approvalId: string }).approvalId;
    const sm = await userWithRole("SALES_MANAGER");
    expect(await fail(decide(sm.auth, approvalId, "APPROVED", null, meta))).toMatch(/permission|rights|approve/i);
    await decide(checker.auth, approvalId, "REJECTED", "Memo is genuine", meta);
    expect((await prisma.fieldCollection.findUniqueOrThrow({ where: { id: fc.id } })).status).toBe("POSTED");
    const r2 = await reverseFieldCollection(poster.auth, fc.id, { reason: "Duplicate memo, confirmed" }, meta);
    await decide(checker.auth, (r2 as { approvalId: string }).approvalId, "APPROVED", null, meta);
    const row = await prisma.fieldCollection.findUniqueOrThrow({ where: { id: fc.id } });
    expect(row).toMatchObject({ status: "REVERSED", reversedById: checker.user.id });
    expect(await held(kamal.id)).toBe("0.00");
  });
});

describe("shortage write-offs and commission offsets (B3)", () => {
  it("requested by sr:POST, posted only when another approver approves; limits checked again at approval", async () => {
    await creditInvoice(rahim.id, "2");
    await collect(rahim.id, "180");
    await createDeposit(poster.auth, { date: TODAY, repId: kamal.id, moneyAccountId: cashId, amount: "100" }, meta);
    // 80 held. Write-off 20.
    expect(await fail(requestAdjustment(poster.auth, "writeOff", { date: TODAY, repId: kamal.id, amount: "80.01", reason: "Lost cash" }, meta))).toMatch(/holds ৳ ?80/);
    const viewer = await userWithCustomRole("SR_VIEW_ONLY", [["sr", "VIEW"]]);
    expect((await call(woPost, "/api/v1/sr-write-offs", viewer, { method: "POST", body: { date: TODAY, repId: kamal.id, amount: "20", reason: "Lost cash" } })).status).toBe(403);
    const wo = await call(woPost, "/api/v1/sr-write-offs", poster, { method: "POST", body: { date: TODAY, repId: kamal.id, amount: "20", reason: "Lost cash on route" } });
    expect(wo.status).toBe(200);
    const w = wo.json.data as { id: string; approvalId: string; status: string };
    expect(w.status).toBe("PENDING");
    expect(await held(kamal.id)).toBe("80.00");
    expect(await fail(decide(poster.auth, w.approvalId, "APPROVED", null, meta))).toMatch(/own|another/);
    await decide(checker.auth, w.approvalId, "APPROVED", null, meta);
    const row = await prisma.srWriteOff.findUniqueOrThrow({ where: { id: w.id }, include: { journalEntry: { include: { lines: { include: { account: true } } } } } });
    expect(row.status).toBe("POSTED");
    expect(row.journalEntry?.source).toBe("SR_WRITE_OFF");
    expect(row.journalEntry?.lines.map((l) => l.account.systemKey).sort()).toEqual(["SR_RECEIVABLE", "SR_SHORTAGE_WRITE_OFF"]);
    expect(await held(kamal.id)).toBe("60.00");

    // Offset: needs commission payable; with none it is refused.
    expect(await fail(requestAdjustment(poster.auth, "offset", { date: TODAY, repId: kamal.id, amount: "10", reason: "Recover shortage" }, meta))).toMatch(/commission payable is ৳ ?0/);
    await earnCommission(kamal.id, "50");
    const off = await requestAdjustment(poster.auth, "offset", { date: TODAY, repId: kamal.id, amount: "40", reason: "Recover shortage" }, meta);
    // Limits are checked again at approval: the cash held drops below the offset meanwhile.
    await createDeposit(poster.auth, { date: TODAY, repId: kamal.id, moneyAccountId: cashId, amount: "30" }, meta);
    expect(await fail(decide(checker.auth, off.approvalId, "APPROVED", null, meta))).toMatch(/holds ৳ ?30/);
    expect(await fail(decide(checker.auth, off.approvalId, "REJECTED", "", meta))).toMatch(/[Rr]eason|note/);
    await decide(checker.auth, off.approvalId, "REJECTED", "Too much at once", meta);
    expect((await prisma.commissionOffset.findUniqueOrThrow({ where: { id: off.id } })).status).toBe("REJECTED");
    const off2 = await requestAdjustment(poster.auth, "offset", { date: TODAY, repId: kamal.id, amount: "30", reason: "Recover shortage" }, meta);
    await decide(third.auth, off2.approvalId, "APPROVED", null, meta);
    expect(await held(kamal.id)).toBe("0.00");
    expect((await repBalance(prisma, kamal.id, "COMMISSION_PAYABLE")).toFixed(2)).toBe("20.00");
    // A decided document is final; documents are never deleted.
    await expect(prisma.$executeRaw`UPDATE "commission_offsets" SET "status" = 'PENDING' WHERE "id" = ${off2.id}`).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(ownerDb.$executeRaw`DELETE FROM "sr_write_offs" WHERE "id" = ${w.id}`).rejects.toThrow(/never deleted/);
    await expect(ownerDb.$executeRaw`DELETE FROM "commission_offsets" WHERE "id" = ${off2.id}`).rejects.toThrow(/never deleted/);
    await expect(prisma.$executeRaw`UPDATE "commission_offsets" SET "amount" = "amount" + 1 WHERE "id" = ${off2.id}`).rejects.toThrow(/DMS_IMMUTABLE/);
    // Direct SQL cannot post a pending request without the approval.
    const pend = await requestAdjustment(poster.auth, "writeOff", { date: TODAY, repId: nasir.id, amount: "0.01", reason: "x".repeat(6) }, meta).catch((e: Error) => e.message);
    expect(String(pend)).toMatch(/holds ৳ ?0.00/);
    const list = await call(woListGet, "/api/v1/sr-write-offs", poster);
    expect((list.json.data as { total: number }).total).toBe(1);
  });
});

describe("self-service scoping and the rep statement (P5-Q5)", () => {
  let me: Who;
  beforeEach(async () => {
    me = await userWithRole("SALES_REPRESENTATIVE");
    await setRepUser(admin, kamal.id, { userId: me.user.id }, meta);
  });
  const rows = (r: { json: { data?: unknown } }) => (r.json.data as { rows: { id: string }[] }).rows.map((x) => x.id);

  it("an SR enters collections for own customers only, sees own entries and deposits, never posts", async () => {
    const inv = await creditInvoice(rahim.id);
    const otherInv = await creditInvoice(karim.id);
    const state = await call(collectionStateGet, `/api/v1/customers/${rahim.id}/collection-state`, me, { params: { id: rahim.id } });
    expect(state.status).toBe(200);
    expect((await call(collectionStateGet, `/api/v1/customers/${karim.id}/collection-state`, me, { params: { id: karim.id } })).status).toBe(404);
    const mine = await call(fcPost, "/api/v1/field-collections", me, { method: "POST", body: { date: TODAY, customerId: rahim.id, amount: "90", saleIds: [inv.id] } });
    expect(mine.status).toBe(200);
    const myId = (mine.json.data as { id: string }).id;
    expect((await call(fcPost, "/api/v1/field-collections", me, { method: "POST", body: { date: TODAY, customerId: karim.id, amount: "90", saleIds: [otherInv.id] } })).status).toBe(404);
    const theirs = await createFieldCollection(entry.auth, { date: TODAY, customerId: karim.id, amount: "10" }, meta);
    expect(rows(await call(fcListGet, "/api/v1/field-collections", me))).toEqual([myId]);
    expect(rows(await call(fcListGet, `/api/v1/field-collections?repId=${nasir.id}`, me))).toEqual([]);
    expect((await call(fcGet, `/api/v1/field-collections/${theirs.id}`, me, { params: { id: theirs.id } })).status).toBe(404);
    expect((await call(fcCancelPost, `/api/v1/field-collections/${theirs.id}/cancel`, me, { method: "POST", params: { id: theirs.id }, body: { reason: "not mine at all" } })).status).toBe(404);
    expect((await call(fcPostPost, `/api/v1/field-collections/${myId}/post`, me, { method: "POST", params: { id: myId } })).status).toBe(403);
    expect((await call(fcReversePost, `/api/v1/field-collections/${myId}/reverse`, me, { method: "POST", params: { id: myId }, body: { reason: "x".repeat(6) } })).status).toBe(403);

    await postFieldCollection(poster.auth, myId, meta);
    await postFieldCollection(poster.auth, theirs.id, meta);
    const myDep = await createDeposit(poster.auth, { date: TODAY, repId: kamal.id, moneyAccountId: cashId, amount: "40" }, meta);
    const theirDep = await createDeposit(poster.auth, { date: TODAY, repId: nasir.id, moneyAccountId: cashId, amount: "10" }, meta);
    expect(rows(await call(depListGet, "/api/v1/sr-deposits", me))).toEqual([myDep.id]);
    expect((await call(depGet, `/api/v1/sr-deposits/${theirDep.id}`, me, { params: { id: theirDep.id } })).status).toBe(404);
    expect((await call(depPost, "/api/v1/sr-deposits", me, { method: "POST", body: { date: TODAY, repId: kamal.id, moneyAccountId: cashId, amount: "1" } })).status).toBe(403);

    // Rep statement: own only, running balance from journal lines.
    const st = await call(statementGet, `/api/v1/sr/${kamal.id}/statement`, me, { params: { id: kamal.id } });
    expect(st.status).toBe(200);
    const s = st.json.data as { opening: string; closing: string; lines: { debit: string; credit: string; balance: string }[] };
    expect(s.opening).toBe("0.00");
    expect(s.lines.map((l) => l.balance)).toEqual(["90.00", "50.00"]);
    expect(s.closing).toBe("50.00");
    expect((await call(statementGet, `/api/v1/sr/${nasir.id}/statement`, me, { params: { id: nasir.id } })).status).toBe(404);
    const later = await call(statementGet, `/api/v1/sr/${kamal.id}/statement?from=2026-12-16`, poster, { params: { id: kamal.id } });
    expect((later.json.data as { opening: string; lines: unknown[] }).opening).toBe("50.00");
    expect((later.json.data as { lines: unknown[] }).lines).toHaveLength(0);
  });
});

describe("worked example: collect, deposit, write off, offset", () => {
  it("leaves every balance where the journal says", async () => {
    await creditInvoice(rahim.id, "10"); // ৳900 due
    await collect(rahim.id, "900");
    await createDeposit(poster.auth, { date: TODAY, repId: kamal.id, moneyAccountId: cashId, amount: "850" }, meta);
    const wo = await requestAdjustment(poster.auth, "writeOff", { date: TODAY, repId: kamal.id, amount: "20", reason: "Torn notes" }, meta);
    await decide(checker.auth, wo.approvalId, "APPROVED", null, meta);
    await earnCommission(kamal.id, "100");
    const off = await requestAdjustment(poster.auth, "offset", { date: TODAY, repId: kamal.id, amount: "30", reason: "Shortage recovered" }, meta);
    await decide(checker.auth, off.approvalId, "APPROVED", null, meta);
    expect(await held(kamal.id)).toBe("0.00");
    expect((await repBalance(prisma, kamal.id, "COMMISSION_PAYABLE")).toFixed(2)).toBe("70.00");
    expect(await cashBal()).toBe("10850.00");
    const [tb] = await prisma.$queryRaw<{ d: string; c: string }[]>`SELECT SUM("debit")::text AS d, SUM("credit")::text AS c FROM "journal_entry_lines"`;
    expect(tb.d).toBe(tb.c);
  });
});
