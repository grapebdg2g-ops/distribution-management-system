/**
 * Phase 4 final review: approval requests and audit entries (migration 20261219001100).
 * Every attack here is plain SQL against a real database, as someone holding the application's
 * database login would send it. "Attested" means the transaction carries the application's write
 * key (withTx does that); an attacker without the key is refused outright, and even with the key the
 * workflow rules hold.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx, type Tx } from "@/server/db";
import { ownerDb, ownerTx } from "../owner-db";
import { decideApproval, requestApproval } from "@/server/modules/approvals/service";
import { decide } from "@/server/modules/approvals/decide";
import { createVoucher, getVoucher, postVoucher } from "@/server/modules/accounting/vouchers";
import { postJournal } from "@/server/posting/journal";
import { audit } from "@/server/audit";
import { freshDb, meta, superAdmin, userWithRole } from "../helpers";

type Who = Awaited<ReturnType<typeof userWithRole>>;
let admin: Who, maker: Who, checker: Who, manager: Who, rep: Who, retired: Who;
const acc: Record<string, string> = {};
let n = 0;

/** A transaction carrying some other key (a guessed or stolen-looking value). */
function withKey<T>(key: string, fn: (tx: Tx) => Promise<T>) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('dms.write_key', ${key}, true)`;
    return fn(tx);
  });
}

/** A pending request raised through the application. */
async function pending(type = "JOURNAL_VOUCHER", entity = "Voucher", by: Who = maker) {
  n += 1;
  return requestApproval(by.auth, { type: type as never, entity, entityId: `doc-${n}-${Date.now()}`, reason: "Large journal", payload: { amount: "60000.00" } }, meta);
}

const row = (id: string) => prisma.approvalRequest.findUniqueOrThrow({ where: { id } });
const sqlStr = (s: string) => `'${s.replace(/'/g, "''")}'`;
const insertSql = (status: string, requester: string, decider: string | null) =>
  `INSERT INTO "approval_requests" ("id","type","entity","entityId","reason","status","requestedById","decidedById","decidedAt","createdAt")
   VALUES ('forged-${status}-${++n}','JOURNAL_VOUCHER','Voucher','v-forged-${n}','forged',${sqlStr(status)},${sqlStr(requester)},${decider ? sqlStr(decider) : "NULL"},${decider ? "now()" : "NULL"},now())`;

beforeAll(async () => {
  await freshDb();
  admin = await superAdmin();
  maker = await userWithRole("ACCOUNTANT");
  checker = await userWithRole("ACCOUNTANT");
  manager = await userWithRole("MANAGER");
  rep = await userWithRole("SALES_REPRESENTATIVE");
  retired = await userWithRole("ACCOUNTANT");
  await prisma.user.update({ where: { id: retired.user.id }, data: { status: "INACTIVE" } });
  for (const [k, code] of Object.entries({ capital: "3100", rent: "6200" })) acc[k] = (await prisma.chartOfAccount.findFirstOrThrow({ where: { code } })).id;
});

describe("1–2. a request cannot be inserted already decided", () => {
  for (const status of ["APPROVED", "REJECTED"]) {
    it(`refuses a direct ${status} insert, with or without the key`, async () => {
      // No key: refused before anything else.
      await expect(prisma.$executeRawUnsafe(insertSql(status, maker.user.id, checker.user.id))).rejects.toThrow(/DMS_APPROVAL_INTEGRITY: approval requests are created and decided only through the application/);
      // A wrong key is no key.
      await expect(withKey("x".repeat(64), (tx) => tx.$executeRawUnsafe(insertSql(status, maker.user.id, checker.user.id)))).rejects.toThrow(/DMS_APPROVAL_INTEGRITY/);
      // Even the application's own transaction cannot create a decided request.
      await expect(withTx((tx) => tx.$executeRawUnsafe(insertSql(status, maker.user.id, checker.user.id)))).rejects.toThrow(/must be PENDING and undecided/);
      await expect(withTx((tx) => tx.approvalRequest.create({ data: { type: "JOURNAL_VOUCHER", entity: "Voucher", entityId: "v-orm", reason: "x", status: status as never, requestedById: maker.user.id, decidedById: checker.user.id, decidedAt: new Date() } })))
        .rejects.toThrow(/must be PENDING and undecided/);
      expect(await prisma.approvalRequest.count({ where: { status: status as never } })).toBe(0);
    });
  }

  it("refuses a PENDING insert without the key, and a pending request carrying a decision", async () => {
    await expect(prisma.$executeRawUnsafe(insertSql("PENDING", maker.user.id, null))).rejects.toThrow(/DMS_APPROVAL_INTEGRITY/);
    await expect(withTx((tx) => tx.approvalRequest.create({ data: { type: "JOURNAL_VOUCHER", entity: "Voucher", entityId: "v-x", reason: "x", requestedById: maker.user.id, decidedById: checker.user.id } })))
      .rejects.toThrow(/must be PENDING and undecided/);
    await expect(withTx((tx) => tx.approvalRequest.create({ data: { type: "JOURNAL_VOUCHER", entity: "Voucher", entityId: "v-x", reason: "x", requestedById: retired.user.id } })))
      .rejects.toThrow(/requester must be an active user/);
  });

  it("stamps the creation time itself", async () => {
    const r = await withTx((tx) => tx.approvalRequest.create({ data: { type: "JOURNAL_VOUCHER", entity: "Voucher", entityId: "v-time", reason: "x", requestedById: maker.user.id, createdAt: new Date("2020-01-01T00:00:00Z") } }));
    expect(Math.abs(r.createdAt.getTime() - Date.now())).toBeLessThan(60_000);
    await withTx((tx) => tx.approvalRequest.update({ where: { id: r.id }, data: { status: "CANCELLED" } }));
  });
});

describe("3–5. a pending request is decided only by an entitled second person", () => {
  it("3. refuses setting a pending request to APPROVED with SQL", async () => {
    const r = await pending();
    const sql = `UPDATE "approval_requests" SET "status" = 'APPROVED', "decidedById" = '${checker.user.id}', "decidedAt" = now() WHERE "id" = '${r.id}'`;
    await expect(prisma.$executeRawUnsafe(sql)).rejects.toThrow(/DMS_APPROVAL_INTEGRITY/);
    await expect(withKey("guess-".repeat(8), (tx) => tx.$executeRawUnsafe(sql))).rejects.toThrow(/DMS_APPROVAL_INTEGRITY/);
    await expect(prisma.$executeRawUnsafe(`UPDATE "approval_requests" SET "status" = 'REJECTED' WHERE "id" = '${r.id}'`)).rejects.toThrow(/DMS_APPROVAL_INTEGRITY/);
    await expect(prisma.$executeRawUnsafe(`UPDATE "approval_requests" SET "status" = 'CANCELLED' WHERE "id" = '${r.id}'`)).rejects.toThrow(/DMS_APPROVAL_INTEGRITY/);
    // An approval needs a decider.
    await expect(withTx((tx) => tx.$executeRawUnsafe(`UPDATE "approval_requests" SET "status" = 'APPROVED' WHERE "id" = '${r.id}'`))).rejects.toThrow(/needs the deciding user/);
    expect((await row(r.id)).status).toBe("PENDING");
  });

  it("4. the requester can never be the approver (database and application)", async () => {
    const r = await pending();
    await expect(withTx((tx) => tx.$executeRawUnsafe(`UPDATE "approval_requests" SET "status" = 'APPROVED', "decidedById" = '${maker.user.id}', "decidedAt" = now() WHERE "id" = '${r.id}'`)))
      .rejects.toThrow(/approval_not_self/);
    await expect(withTx((tx) => tx.$executeRawUnsafe(`UPDATE "approval_requests" SET "status" = 'REJECTED', "decidedById" = '${maker.user.id}', "decidedAt" = now() WHERE "id" = '${r.id}'`)))
      .rejects.toThrow(/approval_not_self/);
    await expect(decideApproval(maker.auth, r.id, "APPROVED", undefined, meta)).rejects.toThrow(/your own request/);
    // Not for a Super Admin either.
    const own = await pending("JOURNAL_VOUCHER", "Voucher", admin);
    await expect(withTx((tx) => tx.approvalRequest.update({ where: { id: own.id }, data: { status: "APPROVED", decidedById: admin.user.id, decidedAt: new Date() } }))).rejects.toThrow(/approval_not_self/);
    expect((await row(r.id)).status).toBe("PENDING");
  });

  it("5. refuses a decision in another user's name without the right permissions", async () => {
    const r = await pending();
    const as = (user: string) => `UPDATE "approval_requests" SET "status" = 'APPROVED', "decidedById" = '${user}', "decidedAt" = now() WHERE "id" = '${r.id}'`;
    // Without the key, even naming an entitled approver is refused.
    await expect(prisma.$executeRawUnsafe(as(checker.user.id))).rejects.toThrow(/DMS_APPROVAL_INTEGRITY/);
    // With the key: a sales representative has no approval rights; a manager lacks accounting:APPROVE;
    // an inactive accountant is no longer an approver; an unknown id is nobody.
    await expect(withTx((tx) => tx.$executeRawUnsafe(as(rep.user.id)))).rejects.toThrow(/not an active user allowed to decide JOURNAL_VOUCHER/);
    await expect(withTx((tx) => tx.$executeRawUnsafe(as(manager.user.id)))).rejects.toThrow(/not an active user allowed to decide JOURNAL_VOUCHER/);
    await expect(withTx((tx) => tx.$executeRawUnsafe(as(retired.user.id)))).rejects.toThrow(/not an active user allowed to decide JOURNAL_VOUCHER/);
    await expect(withTx((tx) => tx.$executeRawUnsafe(as("no-such-user")))).rejects.toThrow(/not an active user allowed|foreign key/);
    // The same rules through the application.
    await expect(decideApproval(rep.auth, r.id, "APPROVED", undefined, meta)).rejects.toThrow();
    await expect(decideApproval(manager.auth, r.id, "APPROVED", undefined, meta)).rejects.toThrow();
    expect((await row(r.id)).status).toBe("PENDING");
    // A manager may decide a type that needs no accounting rights (the database mirrors canDecide).
    const neg = await pending("NEGATIVE_STOCK", "Product");
    await expect(withTx((tx) => tx.$executeRawUnsafe(`UPDATE "approval_requests" SET "status" = 'REJECTED', "decidedById" = '${rep.user.id}', "decisionNote" = 'x' WHERE "id" = '${neg.id}'`)))
      .rejects.toThrow(/not an active user allowed to decide NEGATIVE_STOCK/);
    const ok = await decideApproval(manager.auth, neg.id, "REJECTED", "Not needed", meta);
    expect(ok).toMatchObject({ status: "REJECTED", decidedById: manager.user.id });
  });

  it("refuses unlock and close decisions by anyone but a second system Admin", async () => {
    const fy = await prisma.financialYear.findFirstOrThrow({ where: { isCurrent: true } });
    const adminB = await userWithRole("ADMIN");
    const r = await withTx((tx) => tx.approvalRequest.create({ data: { type: "YEAR_END_CLOSE", entity: "FinancialYear", entityId: fy.id, reason: "t", requestedById: admin.user.id } }));
    await expect(withTx((tx) => tx.approvalRequest.update({ where: { id: r.id }, data: { status: "REJECTED", decidedById: checker.user.id, decisionNote: "x" } }))).rejects.toThrow(/DMS_ADMIN_ONLY|DMS_APPROVAL_INTEGRITY/);
    await withTx((tx) => tx.approvalRequest.update({ where: { id: r.id }, data: { status: "REJECTED", decidedById: adminB.user.id, decidedAt: new Date(), decisionNote: "Not yet" } }));
    expect((await row(r.id)).status).toBe("REJECTED");
  });
});

describe("6–8. a decided request never changes and is never reused", () => {
  it("6. refuses changing what an approved or pending request is about", async () => {
    const r = await pending();
    const approved = await decideApproval(checker.auth, r.id, "APPROVED", "ok", meta);
    expect(approved.status).toBe("APPROVED");
    for (const set of [`"entityId" = 'another-document'`, `"entity" = 'Expense'`, `"type" = 'REVERSAL'`, `"payload" = '{"amount":"90000.00"}'`, `"reason" = 'changed'`, `"requestedById" = '${admin.user.id}'`, `"createdAt" = now() - interval '1 day'`]) {
      await expect(prisma.$executeRawUnsafe(`UPDATE "approval_requests" SET ${set} WHERE "id" = '${r.id}'`)).rejects.toThrow(/DMS_APPROVAL_INTEGRITY/);
      await expect(withTx((tx) => tx.$executeRawUnsafe(`UPDATE "approval_requests" SET ${set} WHERE "id" = '${r.id}'`))).rejects.toThrow(/DMS_IMMUTABLE/);
    }
    // The same for a request still waiting: its amount cannot be raised after it was asked for.
    const p = await pending();
    await expect(withTx((tx) => tx.$executeRawUnsafe(`UPDATE "approval_requests" SET "payload" = '{"amount":"900000.00"}' WHERE "id" = '${p.id}'`))).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(withTx((tx) => tx.$executeRawUnsafe(`UPDATE "approval_requests" SET "entityId" = 'another-document' WHERE "id" = '${p.id}'`))).rejects.toThrow(/DMS_IMMUTABLE/);
    expect(await row(r.id)).toMatchObject({ entityId: r.entityId, entity: "Voucher", type: "JOURNAL_VOUCHER", payload: { amount: "60000.00" } });
  });

  it("7. an approval authorises its own document once and never another", async () => {
    const draft = (amount: string) => createVoucher(maker.auth, { type: "JOURNAL", date: "2026-12-01", narration: "Large adjustment", lines: [
      { accountId: acc.rent, debit: amount, credit: "0" }, { accountId: acc.capital, debit: "0", credit: amount }] }, meta);
    const v1 = await draft("60000"), v2 = await draft("70000");
    const r1 = await postVoucher(maker.auth, v1.id, {}, meta);
    if (r1.status !== "PENDING_APPROVAL") throw new Error("expected approval");
    await decide(checker.auth, r1.approvalId, "APPROVED", "Checked", meta);
    expect((await getVoucher(v1.id)).status).toBe("POSTED");

    // Point the used approval at the second voucher: refused.
    await expect(withTx((tx) => tx.$executeRawUnsafe(`UPDATE "approval_requests" SET "entityId" = '${v2.id}' WHERE "id" = '${r1.approvalId}'`))).rejects.toThrow(/DMS_IMMUTABLE/);
    // Post the second voucher's journal with the first voucher's approval: refused.
    await expect(withTx((tx) => postJournal(tx, { date: "2026-12-01", source: "VOUCHER", sourceId: v2.id, narration: "reuse", userId: maker.user.id, approvalRequestId: r1.approvalId,
      lines: [{ account: { id: acc.rent }, debit: "70000" }, { account: { id: acc.capital }, credit: "70000" }] }))).rejects.toThrow(/DMS_APPROVAL_REQUIRED|Unique constraint/);
    // Through the application the second voucher waits for its own approval.
    const r2 = await postVoucher(maker.auth, v2.id, {}, meta);
    expect(r2.status).toBe("PENDING_APPROVAL");
    if (r2.status === "PENDING_APPROVAL") expect(r2.approvalId).not.toBe(r1.approvalId);
    expect((await getVoucher(v2.id)).status).not.toBe("POSTED");
  });

  it("8. refuses modifying or deleting a decided request, and deleting any request", async () => {
    const a = await pending();
    await decideApproval(checker.auth, a.id, "APPROVED", "ok", meta);
    const rj = await pending();
    await decideApproval(checker.auth, rj.id, "REJECTED", "no", meta);
    const c = await pending();
    await withTx((tx) => tx.approvalRequest.update({ where: { id: c.id }, data: { status: "CANCELLED", decisionNote: "Withdrawn" } }));
    for (const [id, sets] of [
      [a.id, [`"status" = 'REJECTED'`, `"status" = 'PENDING'`, `"status" = 'CANCELLED'`, `"decisionNote" = 'edited'`, `"decidedById" = '${admin.user.id}'`, `"decidedAt" = now() - interval '3 day'`]],
      [rj.id, [`"status" = 'APPROVED'`, `"status" = 'PENDING'`, `"decisionNote" = 'edited'`]],
      [c.id, [`"status" = 'PENDING'`, `"status" = 'APPROVED', "decidedById" = '${checker.user.id}'`]],
    ] as const) {
      for (const set of sets) {
        await expect(withTx((tx) => tx.$executeRawUnsafe(`UPDATE "approval_requests" SET ${set} WHERE "id" = '${id}'`))).rejects.toThrow(/DMS_IMMUTABLE/);
        await expect(prisma.$executeRawUnsafe(`UPDATE "approval_requests" SET ${set} WHERE "id" = '${id}'`)).rejects.toThrow(/DMS_APPROVAL_INTEGRITY/);
      }
    }
    // A second decision through the application is refused too.
    await expect(decideApproval(admin.auth, a.id, "REJECTED", "late", meta)).rejects.toThrow(/already approved/);
    const p = await pending();
    for (const id of [a.id, rj.id, c.id, p.id]) {
      await expect(ownerDb.$executeRawUnsafe(`DELETE FROM "approval_requests" WHERE "id" = '${id}'`)).rejects.toThrow(/DMS_IMMUTABLE: approval requests cannot be deleted/);
      await expect(ownerTx((tx) => tx.approvalRequest.delete({ where: { id } }))).rejects.toThrow(/DMS_IMMUTABLE: approval requests cannot be deleted/);
    }
    await expect(ownerDb.$executeRawUnsafe(`TRUNCATE "approval_requests" CASCADE`)).rejects.toThrow(/DMS_IMMUTABLE/);
    expect(await row(a.id)).toMatchObject({ status: "APPROVED", decidedById: checker.user.id, decisionNote: "ok" });
    expect((await row(rj.id)).status).toBe("REJECTED");
  });
});

describe("9. audit entries come only from the application", () => {
  const insertAudit = (user: string) => `INSERT INTO "audit_logs" ("id","userId","action","entity","entityId","createdAt") VALUES ('forged-audit-${++n}','${user}','APPROVE','Voucher','v-1',now() - interval '30 day')`;

  it("refuses an audit entry without the key", async () => {
    const before = await prisma.auditLog.count();
    await expect(prisma.$executeRawUnsafe(insertAudit(checker.user.id))).rejects.toThrow(/DMS_AUDIT_INTEGRITY: audit entries are written only by the application/);
    await expect(prisma.auditLog.create({ data: { userId: checker.user.id, action: "APPROVE", entity: "Voucher" } })).rejects.toThrow(/DMS_AUDIT_INTEGRITY/);
    await expect(prisma.$transaction(async (tx) => tx.$executeRawUnsafe(insertAudit(admin.user.id)))).rejects.toThrow(/DMS_AUDIT_INTEGRITY/);
    await expect(withKey("0".repeat(64), (tx) => tx.$executeRawUnsafe(insertAudit(admin.user.id)))).rejects.toThrow(/DMS_AUDIT_INTEGRITY/);
    // A key set for the whole session (not one transaction) is checked the same way.
    await expect(prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(`SELECT set_config('dms.write_key', 'not-the-key-not-the-key-not-the-key', false)`);
      await tx.$executeRawUnsafe(insertAudit(admin.user.id));
    })).rejects.toThrow(/DMS_AUDIT_INTEGRITY/);
    expect(await prisma.auditLog.count()).toBe(before);
  });

  it("the database never holds the key itself", async () => {
    const [{ hash }] = await prisma.$queryRaw<{ hash: string }[]>`SELECT dms_app_key_hash() AS "hash"`;
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    const [{ src }] = await prisma.$queryRaw<{ src: string }[]>`SELECT prosrc AS "src" FROM pg_proc WHERE proname = 'dms_app_key_hash'`;
    expect(src).not.toContain(process.env.DMS_DB_WRITE_KEY!);
  });

  it("keeps who, what, when and which record; the time is the server's; entries stay immutable", async () => {
    await audit(prisma, { userId: checker.user.id, action: "EXPORT", entity: "Report", entityId: "trial-balance", ...meta });
    const e = await prisma.auditLog.findFirstOrThrow({ where: { action: "EXPORT", entityId: "trial-balance" } });
    expect(e).toMatchObject({ userId: checker.user.id, entity: "Report" });
    expect(Math.abs(e.createdAt.getTime() - Date.now())).toBeLessThan(60_000);
    // A back-dated time from the application is replaced by the server's.
    const old = await withTx((tx) => tx.auditLog.create({ data: { userId: checker.user.id, action: "EXPORT", entity: "Report", entityId: "backdated", createdAt: new Date("2020-01-01T00:00:00Z") } }));
    expect(old.createdAt.getUTCFullYear()).toBeGreaterThan(2025);
    await expect(withTx((tx) => tx.auditLog.create({ data: { action: " ", entity: "Report" } }))).rejects.toThrow(/needs an action and an entity/);
    await expect(ownerTx((tx) => tx.$executeRawUnsafe(`UPDATE "audit_logs" SET "userId" = '${admin.user.id}' WHERE "id" = '${e.id}'`))).rejects.toThrow(/immutable|DMS_IMMUTABLE/i);
    await expect(ownerTx((tx) => tx.$executeRawUnsafe(`DELETE FROM "audit_logs" WHERE "id" = '${e.id}'`))).rejects.toThrow(/immutable|DMS_IMMUTABLE/i);
    await expect(ownerDb.$executeRawUnsafe(`TRUNCATE "audit_logs"`)).rejects.toThrow(/DMS_IMMUTABLE/);
  });
});

describe("10–12. the real workflow, and requests at the same moment", () => {
  it("10. request → decide through the application, with its audit trail", async () => {
    const r = await pending();
    expect(r).toMatchObject({ status: "PENDING", requestedById: maker.user.id, decidedById: null, decidedAt: null });
    const d = await decideApproval(checker.auth, r.id, "APPROVED", "Checked", meta);
    expect(d).toMatchObject({ status: "APPROVED", decidedById: checker.user.id, decisionNote: "Checked" });
    expect(Math.abs(d.decidedAt!.getTime() - Date.now())).toBeLessThan(60_000);
    const trail = await prisma.auditLog.findMany({ where: { entityId: r.entityId }, orderBy: { createdAt: "asc" } });
    expect(trail.map((t) => [t.action, t.userId])).toEqual([["REQUEST_APPROVAL", maker.user.id], ["APPROVE", checker.user.id]]);
    const rej = await pending();
    await expect(decideApproval(checker.auth, rej.id, "REJECTED", undefined, meta)).rejects.toThrow(/reason/);
    expect(await decideApproval(checker.auth, rej.id, "REJECTED", "Wrong account", meta)).toMatchObject({ status: "REJECTED" });
  });

  it("12. simultaneous requests for one document make one request", async () => {
    const entityId = `doc-same-${Date.now()}`;
    const all = await Promise.all(Array.from({ length: 6 }, () =>
      requestApproval(maker.auth, { type: "JOURNAL_VOUCHER", entity: "Voucher", entityId, reason: "Large journal" }, meta)));
    expect(new Set(all.map((a) => a.id)).size).toBe(1);
    expect(await prisma.approvalRequest.count({ where: { entityId } })).toBe(1);
  });

  it("12. simultaneous decisions: exactly one wins", async () => {
    const checker2 = await userWithRole("ACCOUNTANT");
    for (const [first, second] of [["APPROVED", "APPROVED"], ["APPROVED", "REJECTED"]] as const) {
      const r = await pending();
      const results = await Promise.allSettled([
        decideApproval(checker.auth, r.id, first, "one", meta),
        decideApproval(checker2.auth, r.id, second, "two", meta),
        decideApproval(admin.auth, r.id, first, "three", meta),
      ]);
      expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      for (const x of results) if (x.status === "rejected") expect(String(x.reason)).toMatch(/already (approved|rejected)/);
      const final = await row(r.id);
      expect(["APPROVED", "REJECTED"]).toContain(final.status);
      expect(await prisma.auditLog.count({ where: { entityId: r.entityId, action: { in: ["APPROVE", "REJECT"] } } })).toBe(1);
    }
  });
});
