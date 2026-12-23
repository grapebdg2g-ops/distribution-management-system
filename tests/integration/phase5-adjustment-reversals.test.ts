/**
 * Phase 5 Step 3R (owner decision R1 and the §18.3 decisions, docs/PHASE5_PLAN.md §1.4c, §18): reversal of posted
 * shortage write-offs and commission offsets through a separate compensating document — threshold model, original
 * poster rule, maker-checker with O1, inactive rep, D8 date, audit, database guards, the closed raw-reversal gap of
 * Phase 5 documents and the db:verify checks.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { ownerDb } from "../owner-db";
import { createRep, updateRep } from "@/server/modules/sr/service";
import { setCustomerRep } from "@/server/modules/sr/assignments";
import { createCustomer } from "@/server/modules/customers/service";
import { createSale, postSale } from "@/server/modules/sales/service";
import { createFieldCollection, postFieldCollection } from "@/server/modules/sr/field-collections";
import { createDeposit } from "@/server/modules/sr/deposits";
import { requestAdjustment, reverseAdjustment, type AdjustmentKind } from "@/server/modules/sr/adjustments";
import { calculateStatement, createRule, submitStatement } from "@/server/modules/sr/commission";
import { createCollection } from "@/server/modules/sales/collections";
import { repBalance } from "@/server/modules/sr/ledger";
import { decide } from "@/server/modules/approvals/decide";
import { lockPeriod } from "@/server/modules/accounting/period";
import { postJournal, reverseJournal } from "@/server/posting/journal";
import { runChecks } from "../../scripts/verify-ledgers";
import { fundAccount, freshDb, makeSellable, meta, receiveStock, superAdmin, TODAY, userWithCustomRole, userWithRole } from "../helpers";
import { call as rawCall } from "../http";
import { todayISO } from "@/lib/dates";
import type { AuthContext } from "@/server/auth/session";
import { GET as woListGet, POST as woPost } from "@/app/api/v1/sr-write-offs/route";
import { POST as woReversePost } from "@/app/api/v1/sr-write-offs/[id]/reverse/route";
import { POST as offReversePost } from "@/app/api/v1/commission-offsets/[id]/reverse/route";

type Who = { user: { id: string }; auth: AuthContext; token: string; csrf: string };

let keyN = 0;
const call: typeof rawCall = (route, path, who, o = {}) => rawCall(route, path, who, o.method && o.method !== "GET" ? { idempotencyKey: `r-${Date.now()}-${++keyN}`, ...o } : o);
const fail = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as Error).message; } throw new Error("expected a refusal"); };

let admin: AuthContext;
let cashId: string;
let soap: { id: string };
let kamal: { id: string };
let rahim: { id: string };
let requester: Who; // Accountant: requests write-offs / offsets
let checker: Who; // Accountant: approves them, so is the original poster (§18.3 point 4)
let third: Who; // a third Accountant

const held = async () => (await repBalance(prisma, kamal.id, "SR_RECEIVABLE")).toFixed(2);
const owed = async () => (await repBalance(prisma, kamal.id, "COMMISSION_PAYABLE")).toFixed(2);
const setThreshold = (v: string) => prisma.systemSetting.upsert({ where: { key: "posting.journalApprovalThreshold" }, update: { value: v }, create: { key: "posting.journalApprovalThreshold", value: v, group: "BUSINESS" } });
const earnCommission = (amount: string) => withTx((tx) => postJournal(tx, {
  date: TODAY, source: "COMMISSION", narration: "test commission", userId: admin.user.id,
  lines: [{ account: { key: "COMMISSION_EXPENSE" }, debit: amount, salesRepId: kamal.id }, { account: { key: "COMMISSION_PAYABLE" }, credit: amount, salesRepId: kamal.id }],
}));
/** Field cash for Kamal: a credit invoice of qty × ৳90 collected in the field and posted. */
const fieldCash = async (qty: string, date = TODAY) => {
  const s = await createSale(admin, { date, customerId: rahim.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty }] }, meta);
  await postSale(admin, s.id, {}, meta);
  const fc = await createFieldCollection(third.auth, { date, customerId: rahim.id, amount: (Number(qty) * 90).toFixed(2) }, meta);
  await postFieldCollection(requester.auth, fc.id, meta);
  return fc;
};
/** Request by `requester`, approved (so posted) by `checker`. */
const posted = async (kind: AdjustmentKind, amount: string, date = TODAY) => {
  const r = await requestAdjustment(requester.auth, kind, { date, repId: kamal.id, amount, reason: kind === "writeOff" ? "Lost on route" : "Recover shortage" }, meta);
  await decide(checker.auth, r.approvalId, "APPROVED", null, meta);
  return r;
};
const snapshot = async (kind: AdjustmentKind, id: string) => (kind === "writeOff"
  ? prisma.srWriteOff.findUniqueOrThrow({ where: { id } })
  : prisma.commissionOffset.findUniqueOrThrow({ where: { id } }));

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cashId, "10000");
  soap = await makeSellable({ name: "Soap", wholesale: "90", retail: "100" });
  await receiveStock(soap.id, "500", "80", "2026-11-20");
  kamal = await createRep(admin, { name: "Kamal", type: "SR", mobile: "01911000001" }, meta);
  rahim = await createCustomer(admin, { name: "Rahim Store", mobile: "01811000001", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "1000000" }, meta);
  await setCustomerRep(admin, rahim.id, { repId: kamal.id, reason: "Route 1" }, meta);
  requester = await userWithRole("ACCOUNTANT");
  checker = await userWithRole("ACCOUNTANT");
  third = await userWithRole("ACCOUNTANT");
});

describe("direct reversal at or below the threshold (R1 (3)–(5), (7), (8))", () => {
  it("a separate document mirrors the original; the original and its date never change; never by the original poster", async () => {
    await setThreshold("90");
    await fieldCash("2"); // ৳180 held
    const w = await posted("writeOff", "90"); // = threshold: direct
    expect(await held()).toBe("90.00");
    const before = await snapshot("writeOff", w.id);

    // The approver whose decision posted it is the original poster (§18.3 point 4): refused, and audited.
    expect(await fail(reverseAdjustment(checker.auth, "writeOff", w.id, { reason: "Cash was found" }, meta))).toMatch(/your approval posted it/);
    expect(await prisma.auditLog.count({ where: { entityId: w.id, action: "REVERSE_REFUSED" } })).toBe(1);
    // A reason is required; both permissions are required.
    expect(await fail(reverseAdjustment(third.auth, "writeOff", w.id, { reason: "" }, meta))).toMatch(/[Vv]alidation|[Rr]eason/);
    const sm = await userWithRole("SALES_MANAGER"); // sr:POST only
    expect((await call(woReversePost, `/api/v1/sr-write-offs/${w.id}/reverse`, sm, { method: "POST", params: { id: w.id }, body: { reason: "Cash was found" } })).status).toBe(403);
    const srOnly = await userWithCustomRole("SR_APPROVER_ONLY", [["sr", "VIEW"], ["sr", "APPROVE"]]);
    expect((await call(woReversePost, `/api/v1/sr-write-offs/${w.id}/reverse`, srOnly, { method: "POST", params: { id: w.id }, body: { reason: "Cash was found" } })).status).toBe(403);

    // The original requester is not barred (§18.3 point 4).
    const res = await call(woReversePost, `/api/v1/sr-write-offs/${w.id}/reverse`, requester, { method: "POST", params: { id: w.id }, body: { reason: "Cash was found in the van" } });
    expect(res.status).toBe(200);
    const out = res.json.data as { status: string; reversalNo: string; date: string };
    expect(out.status).toBe("REVERSED");
    expect(out.reversalNo).toMatch(/^SWR/);
    expect(out.date).toBe(TODAY); // D8: the original date while its period is open
    expect(await held()).toBe("180.00");

    // The original row is exactly as posted.
    expect(await snapshot("writeOff", w.id)).toEqual(before);
    const rev = await prisma.srAdjustmentReversal.findUniqueOrThrow({ where: { writeOffId: w.id }, include: { reversalEntry: { include: { lines: { include: { account: true } } } } } });
    expect(rev).toMatchObject({ repId: kamal.id, amount: expect.anything(), reason: "Cash was found in the van", approvalId: null, reversedById: requester.user.id });
    expect(rev.reversalEntry.source).toBe("REVERSAL");
    expect(rev.reversalEntry.reversalOfId).toBe(before.journalEntryId);
    expect(rev.reversalEntry.lines.map((l) => [l.account.systemKey, l.debit.toFixed(2), l.credit.toFixed(2), l.salesRepId]).sort()).toEqual([
      ["SR_RECEIVABLE", "90.00", "0.00", kamal.id], ["SR_SHORTAGE_WRITE_OFF", "0.00", "90.00", null],
    ]);
    expect((await prisma.journalEntry.findUniqueOrThrow({ where: { id: before.journalEntryId! } })).status).toBe("REVERSED");
    expect(await prisma.auditLog.count({ where: { entityId: w.id, action: "REVERSE" } })).toBe(1);

    // Reversed once only; the list shows it.
    expect(await fail(reverseAdjustment(third.auth, "writeOff", w.id, { reason: "Again please" }, meta))).toMatch(/already reversed by SWR/);
    const list = await call(woListGet, "/api/v1/sr-write-offs", requester);
    const row = (list.json.data as { rows: { id: string; status: string; reversal: { reversalNo: string } | null }[] }).rows.find((x) => x.id === w.id)!;
    expect(row.status).toBe("POSTED");
    expect(row.reversal?.reversalNo).toBe(out.reversalNo);
  });

  it("a commission offset reversal restores both the cash held and the commission owed", async () => {
    await fieldCash("1");
    await earnCommission("200");
    const o = await posted("offset", "60");
    expect([await held(), await owed()]).toEqual(["30.00", "140.00"]);
    const r = await call(offReversePost, `/api/v1/commission-offsets/${o.id}/reverse`, third, { method: "POST", params: { id: o.id }, body: { reason: "Offset entered twice" } });
    expect(r.status).toBe(200);
    expect((r.json.data as { reversalNo: string }).reversalNo).toMatch(/^COR/);
    expect([await held(), await owed()]).toEqual(["90.00", "200.00"]);
    expect((await snapshot("offset", o.id)).status).toBe("POSTED");
  });

  it("concurrent reversals of the same document: only one succeeds", async () => {
    await fieldCash("1");
    const w = await posted("writeOff", "40");
    const results = await Promise.allSettled([requester, third, requester].map((u) => reverseAdjustment(u.auth, "writeOff", w.id, { reason: "Cash was found" }, meta)));
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.srAdjustmentReversal.count()).toBe(1);
    expect(await held()).toBe("90.00");
  });

  it("D8: when the original's period is locked the reversal is dated today; the original keeps its date", async () => {
    await fieldCash("1", "2026-12-01");
    const w = await posted("writeOff", "50", "2026-12-01");
    const fy = await prisma.financialYear.findFirstOrThrow({ where: { isCurrent: true } });
    await lockPeriod(admin, fy.id, { lockedThrough: "2026-12-05" }, meta);
    const r = await reverseAdjustment(third.auth, "writeOff", w.id, { reason: "Cash was found" }, meta);
    expect((r as { date: string }).date).toBe(todayISO());
    expect((await snapshot("writeOff", w.id)).date.toISOString().slice(0, 10)).toBe("2026-12-01");
  });
});

describe("above the threshold: approval request (R1 (4), (6), O1)", () => {
  it("+0.01 needs a request; the requester never decides; the original poster may approve another user's request", async () => {
    await setThreshold("50");
    await fieldCash("1");
    const w = await posted("writeOff", "50.01");
    const r = await reverseAdjustment(third.auth, "writeOff", w.id, { reason: "Cash was found" }, meta);
    expect(r.status).toBe("PENDING_APPROVAL");
    const approvalId = (r as { approvalId: string }).approvalId;
    expect(await prisma.srAdjustmentReversal.count()).toBe(0);
    expect(await fail(reverseAdjustment(requester.auth, "writeOff", w.id, { reason: "Second try" }, meta))).toMatch(/already waiting/);
    // Requester ≠ approver; both permissions needed; refused decisions are audited.
    expect(await fail(decide(third.auth, approvalId, "APPROVED", null, meta))).toMatch(/own request/);
    const sm = await userWithRole("SALES_MANAGER");
    expect(await fail(decide(sm.auth, approvalId, "APPROVED", null, meta))).toMatch(/permission|approve/i);
    expect(await prisma.auditLog.count({ where: { entityId: w.id, action: "REVERSE_REFUSED" } })).toBeGreaterThanOrEqual(2);
    // O1: the checker posted the write-off (their approval) and may approve another user's reversal request.
    await decide(checker.auth, approvalId, "APPROVED", "Agreed", meta);
    const rev = await prisma.srAdjustmentReversal.findUniqueOrThrow({ where: { writeOffId: w.id } });
    expect(rev).toMatchObject({ approvalId, reversedById: checker.user.id });
    expect(await held()).toBe("90.00");
    expect((await snapshot("writeOff", w.id)).status).toBe("POSTED");
    const audits = (await prisma.auditLog.findMany({ where: { entityId: w.id }, select: { action: true } })).map((a) => a.action);
    expect(audits).toEqual(expect.arrayContaining(["REVERSE_REQUESTED", "REVERSE", "REVERSE_REFUSED"]));
  });

  it("a rejected request reverses nothing and can be requested again", async () => {
    await setThreshold("10");
    await fieldCash("1");
    await earnCommission("100");
    const o = await posted("offset", "40");
    const r = await reverseAdjustment(requester.auth, "offset", o.id, { reason: "Offset entered twice" }, meta);
    const id = (r as { approvalId: string }).approvalId;
    expect(await fail(decide(third.auth, id, "REJECTED", "", meta))).toMatch(/reason/i);
    await decide(third.auth, id, "REJECTED", "The offset was right", meta);
    expect(await prisma.srAdjustmentReversal.count()).toBe(0);
    expect([await held(), await owed()]).toEqual(["50.00", "60.00"]);
    expect(await prisma.auditLog.count({ where: { entityId: o.id, action: "REVERSE_REJECTED" } })).toBe(1);
    const again = await reverseAdjustment(requester.auth, "offset", o.id, { reason: "Offset entered twice, confirmed" }, meta);
    await decide(third.auth, (again as { approvalId: string }).approvalId, "APPROVED", null, meta);
    expect([await held(), await owed()]).toEqual(["90.00", "100.00"]);
  });
});

describe("inactive SR/DSR (§18.3 point 3) and other refusals", () => {
  it("refused while the rep is inactive; allowed once it is reactivated", async () => {
    await fieldCash("1");
    const w = await posted("writeOff", "90"); // Kamal holds nothing now
    await setCustomerRep(admin, rahim.id, { repId: null, reason: "Route closed" }, meta);
    const r = await prisma.salesRepresentative.findUniqueOrThrow({ where: { id: kamal.id }, include: { employee: true } });
    const edit = (status: string) => updateRep(admin, kamal.id, { name: r.employee.name, type: r.type, mobile: r.employee.mobile, status, ...(status === "INACTIVE" ? { exitDate: "2026-12-15" } : {}) }, meta); // P2: an exit date (Phase 5 Step 6b)
    await edit("INACTIVE");
    expect(await fail(reverseAdjustment(third.auth, "writeOff", w.id, { reason: "Cash was found" }, meta))).toMatch(/inactive/);
    await edit("ACTIVE");
    await reverseAdjustment(third.auth, "writeOff", w.id, { reason: "Cash was found" }, meta);
    expect(await held()).toBe("90.00");
  });

  it("pending and rejected documents cannot be reversed", async () => {
    await fieldCash("1");
    const p = await requestAdjustment(requester.auth, "writeOff", { date: TODAY, repId: kamal.id, amount: "10", reason: "Lost on route" }, meta);
    expect(await fail(reverseAdjustment(third.auth, "writeOff", p.id, { reason: "Not needed" }, meta))).toMatch(/only a posted/i);
    await decide(checker.auth, p.approvalId, "REJECTED", "No", meta);
    expect(await fail(reverseAdjustment(third.auth, "writeOff", p.id, { reason: "Not needed" }, meta))).toMatch(/rejected/);
  });
});

describe("database guards (direct SQL) and the closed raw-reversal gap (§18.3 point 5)", () => {
  it("refuses forged, unapproved, wrong-journal, edited or deleted reversals and edits of the original", async () => {
    await setThreshold("50");
    await fieldCash("2");
    const small = await posted("writeOff", "20");
    const big = await posted("writeOff", "60");
    const sw = await snapshot("writeOff", small.id);
    const bw = await snapshot("writeOff", big.id);
    const ins = (o: { id: string; writeOffId: string; amount: string; entry: string; by: string; approvalId?: string | null }) => prisma.$executeRaw`
      INSERT INTO "sr_adjustment_reversals" ("id","reversalNo","date","writeOffId","repId","amount","reason","reversalEntryId","approvalId","reversedById")
      VALUES (${o.id}, ${"X-" + o.id}, ${TODAY}::date, ${o.writeOffId}, ${kamal.id}, ${o.amount}::numeric, 'forged reversal', ${o.entry}, ${o.approvalId ?? null}, ${o.by})`;
    // A journal that is not the reversal of the original entry.
    const other = await withTx((tx) => postJournal(tx, { date: TODAY, source: "OPENING_BALANCE", narration: "x", userId: admin.user.id,
      lines: [{ account: { key: "CASH" }, debit: "1" }, { account: { key: "CAPITAL" }, credit: "1" }] }));
    await expect(ins({ id: "f1", writeOffId: small.id, amount: "20", entry: other.id, by: third.user.id })).rejects.toThrow(/reversal of its own journal/);
    // A real mirror reversal, but unlinked to a document: refused at commit (gap closed).
    await expect(withTx((tx) => reverseJournal(tx, sw.journalEntryId!, { date: TODAY, reason: "raw", userId: third.user.id }))).rejects.toThrow(/only through its own document/);
    // Linked but forged: above the threshold without approval; by the original poster; wrong amount.
    await expect(withTx(async (tx) => {
      const e = await reverseJournal(tx, bw.journalEntryId!, { date: TODAY, reason: "raw", userId: third.user.id });
      await tx.$executeRaw`INSERT INTO "sr_adjustment_reversals" ("id","reversalNo","date","writeOffId","repId","amount","reason","reversalEntryId","reversedById") VALUES ('f2','X-2',${TODAY}::date,${big.id},${kamal.id},60,'forged reversal',${e.id},${third.user.id})`;
    })).rejects.toThrow(/needs an independent approval/);
    await expect(withTx(async (tx) => {
      const e = await reverseJournal(tx, sw.journalEntryId!, { date: TODAY, reason: "raw", userId: checker.user.id });
      await tx.$executeRaw`INSERT INTO "sr_adjustment_reversals" ("id","reversalNo","date","writeOffId","repId","amount","reason","reversalEntryId","reversedById") VALUES ('f3','X-3',${TODAY}::date,${small.id},${kamal.id},20,'forged reversal',${e.id},${checker.user.id})`;
    })).rejects.toThrow(/cannot reverse it directly/);
    await expect(withTx(async (tx) => {
      const e = await reverseJournal(tx, sw.journalEntryId!, { date: TODAY, reason: "raw", userId: third.user.id });
      await tx.$executeRaw`INSERT INTO "sr_adjustment_reversals" ("id","reversalNo","date","writeOffId","repId","amount","reason","reversalEntryId","reversedById") VALUES ('f4','X-4',${TODAY}::date,${small.id},${kamal.id},19,'forged reversal',${e.id},${third.user.id})`;
    })).rejects.toThrow(/rep and amount/);
    const viewer = await userWithCustomRole("SR_VIEW_ONLY", [["sr", "VIEW"]]);
    await expect(withTx(async (tx) => {
      const e = await reverseJournal(tx, sw.journalEntryId!, { date: TODAY, reason: "raw", userId: viewer.user.id });
      await tx.$executeRaw`INSERT INTO "sr_adjustment_reversals" ("id","reversalNo","date","writeOffId","repId","amount","reason","reversalEntryId","reversedById") VALUES ('f5','X-5',${TODAY}::date,${small.id},${kamal.id},20,'forged reversal',${e.id},${viewer.user.id})`;
    })).rejects.toThrow(/needs sr:APPROVE and accounting:APPROVE/);
    // Nothing above left a trace.
    expect(await prisma.srAdjustmentReversal.count()).toBe(0);
    expect((await prisma.journalEntry.findUniqueOrThrow({ where: { id: sw.journalEntryId! } })).status).toBe("POSTED");

    // A genuine reversal is then immutable; the original row never changes.
    await reverseAdjustment(third.auth, "writeOff", small.id, { reason: "Cash was found" }, meta);
    const rev = await prisma.srAdjustmentReversal.findUniqueOrThrow({ where: { writeOffId: small.id } });
    await expect(prisma.$executeRaw`UPDATE "sr_adjustment_reversals" SET "reason" = 'changed reason' WHERE "id" = ${rev.id}`).rejects.toThrow(/never changes/);
    await expect(ownerDb.$executeRaw`DELETE FROM "sr_adjustment_reversals" WHERE "id" = ${rev.id}`).rejects.toThrow(/never deleted/);
    await expect(prisma.$executeRaw`UPDATE "sr_write_offs" SET "status" = 'REJECTED' WHERE "id" = ${small.id}`).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(prisma.$executeRaw`UPDATE "sr_write_offs" SET "date" = '2026-12-01' WHERE "id" = ${small.id}`).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(ins({ id: "f6", writeOffId: small.id, amount: "20", entry: rev.reversalEntryId, by: third.user.id })).rejects.toThrow(/[Uu]nique/);
  });

  it("raw reversals of field-collection receipts and deposits are refused unless their document records them", async () => {
    const fc = await fieldCash("1");
    const d = await createDeposit(requester.auth, { date: TODAY, repId: kamal.id, moneyAccountId: cashId, amount: "40" }, meta);
    const pay = await prisma.fieldCollection.findUniqueOrThrow({ where: { id: fc.id }, include: { payment: true } });
    const dep = await prisma.srDeposit.findUniqueOrThrow({ where: { id: d.id } });
    for (const je of [pay.payment!.journalEntryId, dep.journalEntryId]) {
      await expect(withTx((tx) => reverseJournal(tx, je, { date: TODAY, reason: "raw", userId: third.user.id }))).rejects.toThrow(/only through its own document/);
    }
    // Other journals keep their Phase 1–4 reversal behaviour (e.g. a commission entry, an opening balance).
    const e = await earnCommission("10");
    await withTx((tx) => reverseJournal(tx, e.id, { date: TODAY, reason: "test", userId: admin.user.id }));
  });
});

describe("Phase 6 Step 2a (OD-50): the mirror rule holds for Phase 5 documents too", () => {
  it("refuses a deposit reversal that takes the money from another account", async () => {
    await fieldCash("1");
    const d = await createDeposit(requester.auth, { date: TODAY, repId: kamal.id, moneyAccountId: cashId, amount: "40" }, meta);
    const dep = await prisma.srDeposit.findUniqueOrThrow({ where: { id: d.id } });
    const forged = (money: "CASH" | "CAPITAL") => withTx(async (tx) => {
      const e = await postJournal(tx, { date: TODAY, source: "REVERSAL", sourceId: dep.journalEntryId, narration: "raw", userId: third.user.id, reversalOfId: dep.journalEntryId,
        lines: [{ account: { key: "SR_RECEIVABLE" }, debit: "40", salesRepId: kamal.id }, { account: { key: money }, credit: "40" }] });
      await tx.journalEntry.update({ where: { id: dep.journalEntryId }, data: { status: "REVERSED" } });
      await tx.srDeposit.update({ where: { id: d.id }, data: { status: "REVERSED", reversedById: third.user.id, reversedAt: new Date(), reversalReason: "raw reversal", reversalEntryId: e.id } });
    });
    await expect(forged("CAPITAL")).rejects.toThrow(/DMS_REVERSAL_NOT_MIRROR/);
    await forged("CASH"); // control: the same statements with the right account are accepted
  });
});

describe("db:verify (R1 checks)", () => {
  it("passes on reversals written by the services and names a forged state", async () => {
    await setThreshold("50");
    // Commission earned through a real posted statement (Step 4): db:verify reconciles Commission Payable with its
    // documents, so a plain test journal would be reported there.
    await createRule(admin, { repType: "SR", rate: "2", effectiveFrom: "2026-07-01" }, meta);
    const inv = await createSale(admin, { date: "2026-11-25", customerId: rahim.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "60" }] }, meta);
    await postSale(admin, inv.id, {}, meta);
    await createCollection(admin, { date: "2026-11-26", customerId: rahim.id, moneyAccountId: cashId, amount: "5400", saleIds: [inv.id], onlyChosen: true }, meta);
    const st = await calculateStatement(requester.auth, { repId: kamal.id, month: "2026-11" }, meta);
    const sub = await submitStatement(requester.auth, st.id, meta);
    await decide(checker.auth, sub.approvalId, "APPROVED", null, meta);
    expect(await owed()).toBe("108.00");
    await fieldCash("2");
    const w = await posted("writeOff", "30");
    await reverseAdjustment(third.auth, "writeOff", w.id, { reason: "Cash was found" }, meta);
    const o = await posted("offset", "60");
    const r = await reverseAdjustment(third.auth, "offset", o.id, { reason: "Offset entered twice" }, meta);
    await decide(requester.auth, (r as { approvalId: string }).approvalId, "APPROVED", null, meta);
    const results = await runChecks(process.env.DATABASE_URL!);
    expect(results.filter((x) => !x.ok)).toEqual([]);
    expect(results.filter((x) => /write-off|offset/i.test(x.name)).length).toBeGreaterThanOrEqual(3);

    // Forge: drop the guards for one statement as the table owner would, then let db:verify find it.
    const wr = await prisma.srAdjustmentReversal.findUniqueOrThrow({ where: { writeOffId: w.id } });
    await ownerDb.$transaction([
      ownerDb.$executeRawUnsafe(`ALTER TABLE "sr_adjustment_reversals" DISABLE TRIGGER "sr_adjustment_reversals_guard"`),
      ownerDb.$executeRaw`UPDATE "sr_adjustment_reversals" SET "reversedById" = ${checker.user.id} WHERE "id" = ${wr.id}`,
      ownerDb.$executeRawUnsafe(`ALTER TABLE "sr_adjustment_reversals" ENABLE TRIGGER "sr_adjustment_reversals_guard"`),
    ]);
    const after = await runChecks(process.env.DATABASE_URL!);
    const bad = after.filter((x) => !x.ok);
    expect(bad).toHaveLength(1);
    expect(bad[0].problems[0]).toMatch(/reversed directly by the user who posted the original/);
  });
});

// Keep the write-off request route covered for the reversal UI's data (status stays POSTED, reversal attached).
describe("API: request then reverse", () => {
  it("lists the reversal against the posted write-off", async () => {
    await fieldCash("1");
    const req = await call(woPost, "/api/v1/sr-write-offs", requester, { method: "POST", body: { date: TODAY, repId: kamal.id, amount: "15", reason: "Lost on route" } });
    const id = (req.json.data as { id: string; approvalId: string });
    await decide(checker.auth, id.approvalId, "APPROVED", null, meta);
    await reverseAdjustment(third.auth, "writeOff", id.id, { reason: "Cash was found" }, meta);
    const list = await call(woListGet, "/api/v1/sr-write-offs?status=POSTED", third);
    expect((list.json.data as { rows: { reversal: unknown }[] }).rows[0].reversal).not.toBeNull();
  });
});

describe("authorization evidence in the reversal audit entry (owner approval of 17-12-2026)", () => {
  type Evidence = { actorId: string; at: string; threshold: string; permissions: { "sr:APPROVE": boolean; "accounting:APPROVE": boolean; superAdmin: boolean } };
  const entry = async (entityId: string, action: string) => {
    const a = await prisma.auditLog.findFirstOrThrow({ where: { entityId, action } });
    return { row: a, ev: (a.after as { authorization: Evidence }).authorization };
  };
  const near = (ev: Evidence, createdAt: Date) => expect(Math.abs(new Date(ev.at).getTime() - createdAt.getTime())).toBeLessThan(60_000);

  it("direct: the reverser, the time, the threshold in force and both permissions are stored and never re-derived", async () => {
    await setThreshold("90");
    await fieldCash("2");
    const w = await posted("writeOff", "90");
    const reverser = await userWithCustomRole("SR_REVERSER", [["sr", "VIEW"], ["sr", "APPROVE"], ["accounting", "APPROVE"]]);
    const before = Date.now();
    const out = await reverseAdjustment(reverser.auth, "writeOff", w.id, { reason: "Cash was found in the van" }, meta);
    expect(out.status).toBe("REVERSED");
    const { row, ev } = await entry(w.id, "REVERSE");
    expect(row.userId).toBe(reverser.user.id);
    expect(ev).toEqual({
      actorId: reverser.user.id, at: expect.any(String), threshold: "90.00",
      permissions: { "sr:APPROVE": true, "accounting:APPROVE": true, superAdmin: false },
    });
    expect(new Date(ev.at).getTime()).toBeGreaterThanOrEqual(before - 1000);
    near(ev, row.createdAt);
    expect((row.after as { path: string }).path).toBe("direct");

    // Later changes of the setting or of the role do not change the stored evidence.
    await setThreshold("10");
    const role = await prisma.role.findFirstOrThrow({ where: { code: "SR_REVERSER" } });
    const acc = await prisma.permission.findFirstOrThrow({ where: { module: "accounting", action: "APPROVE" } });
    await prisma.rolePermission.deleteMany({ where: { roleId: role.id, permissionId: acc.id } });
    expect((await entry(w.id, "REVERSE")).ev).toEqual(ev);
    // The audit entry itself is immutable.
    expect(await fail(ownerDb.$executeRaw`UPDATE "audit_logs" SET "after" = '{}'::jsonb WHERE "id" = ${row.id}`)).toMatch(/DMS_IMMUTABLE/);
    expect(await fail(ownerDb.$executeRaw`DELETE FROM "audit_logs" WHERE "id" = ${row.id}`)).toMatch(/DMS_IMMUTABLE/);
  });

  it("above the threshold: the request stores the requester's snapshot; the reversal stores the approver's", async () => {
    await setThreshold("50");
    await fieldCash("1");
    await earnCommission("100");
    const o = await posted("offset", "50.01");
    const r = await reverseAdjustment(third.auth, "offset", o.id, { reason: "Offset entered twice" }, meta);
    expect(r.status).toBe("PENDING_APPROVAL");
    const req = await entry(o.id, "REVERSE_REQUESTED");
    expect(req.row.userId).toBe(third.user.id);
    expect(req.ev).toMatchObject({ actorId: third.user.id, threshold: "50.00", permissions: { "sr:APPROVE": true, "accounting:APPROVE": true, superAdmin: false } });
    near(req.ev, req.row.createdAt);

    // The threshold changes between request and decision: the reversal records the value in force when it is applied.
    await setThreshold("40");
    await decide(admin, (r as { approvalId: string }).approvalId, "APPROVED", "Checked", meta);
    const rev = await entry(o.id, "REVERSE");
    expect(rev.row.userId).toBe(admin.user.id);
    expect(rev.ev).toMatchObject({ actorId: admin.user.id, threshold: "40.00", permissions: { "sr:APPROVE": true, "accounting:APPROVE": true, superAdmin: true } });
    near(rev.ev, rev.row.createdAt);
    expect(rev.row.after).toMatchObject({ path: "request", approvalRequestId: (r as { approvalId: string }).approvalId });
    // The request entry is unchanged.
    expect((await entry(o.id, "REVERSE_REQUESTED")).ev).toEqual(req.ev);
  });

  it("a rejection stores the deciding user's snapshot", async () => {
    await setThreshold("10");
    await fieldCash("1");
    const w = await posted("writeOff", "40");
    const r = await reverseAdjustment(requester.auth, "writeOff", w.id, { reason: "Cash was found" }, meta);
    await decide(third.auth, (r as { approvalId: string }).approvalId, "REJECTED", "The write-off was right", meta);
    const { row, ev } = await entry(w.id, "REVERSE_REJECTED");
    expect(row.userId).toBe(third.user.id);
    expect(ev).toMatchObject({ actorId: third.user.id, threshold: "10.00", permissions: { "sr:APPROVE": true, "accounting:APPROVE": true, superAdmin: false } });
  });
});
