/**
 * Phase 5 Step 7a — messaging outbox, worker and database guards (docs/PHASE5_STEP7_PLAN.md §3, §4, §9;
 * P5-Q15 – Q17; OD-19 – OD-21, OD-23). No real SMS or e-mail is sent: SMS uses the log-only driver and e-mail
 * nodemailer's in-memory JSON transport.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import nodemailer from "nodemailer";
import { prisma, withTx } from "@/server/db";
import { ownerDb, ownerTx } from "../owner-db";
import { createCustomer } from "@/server/modules/customers/service";
import { enqueueMessages, type MessageDraft } from "@/server/modules/messaging/outbox";
import { claimDue, deliver, reclaimStale, runRound } from "@/server/modules/messaging/worker";
import { defaultDrivers, logSmsDriver, smtpEmailDriver, type Driver, type Drivers } from "@/server/modules/messaging/drivers";
import { MessagingConfigError } from "@/server/modules/messaging/config";
import { getSettings, updateSettings } from "@/server/modules/settings/service";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, meta, superAdmin, userWithRole } from "../helpers";
import type { AuthContext } from "@/server/auth/session";

const fail = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as Error).message; } throw new Error("expected a refusal"); };
const sqlFail = (sql: string) => fail(ownerTx((tx) => tx.$executeRawUnsafe(sql)));
const MIN = 60_000;

const SMTP_ENV = { SMTP_HOST: "smtp.test.invalid", SMTP_PORT: "587", SMTP_FROM: "DMS Test <no-reply@test.invalid>", SMTP_USER: "smtp-user-test", SMTP_PASSWORD: "Smtp-Pass-Test-91" };
const ENV_KEYS = ["SMTP_HOST", "SMTP_PORT", "SMTP_FROM", "SMTP_USER", "SMTP_PASSWORD", "SMS_DRIVER"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const setEmailConfigured = (on: boolean) => {
  for (const k of ENV_KEYS) delete process.env[k];
  if (on) Object.assign(process.env, SMTP_ENV);
};
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

let admin: AuthContext;
let staff: { id: string; mobile: string | null; email: string | null };
let cust: { id: string };
let n = 0;
const key = (event = "PAYMENT_RECEIVED") => `${event}:t${Date.now().toString(36)}-${++n}`;
const payment = (over: Partial<MessageDraft> = {}): MessageDraft => ({
  event: "PAYMENT_RECEIVED", channel: "SMS", recipient: "01712345678", customerId: cust.id, dedupKey: key(),
  values: { customer_name: "Test Store", receipt_no: "MR-TEST-1", amount: "৳500.00", date: "15-12-2026", due: "৳1,000.00", company: "Test Distribution Ltd" },
  ...over,
});
const queue = (drafts: MessageDraft[]) => withTx((tx) => enqueueMessages(tx, drafts));
const row = (dedupKey: string) => prisma.messageLog.findUniqueOrThrow({ where: { dedupKey } });

/** Succeeds for every message except the ids in `failIds`, which throw `error`. */
function testDrivers(opts: { failIds?: Set<string>; error?: Error; sent?: string[] } = {}): Drivers {
  const d: Driver = {
    async send(m) {
      if (opts.failIds?.has(m.id)) throw opts.error ?? new Error("Connection refused");
      opts.sent?.push(m.id);
      return { providerRef: m.channel === "SMS" ? "LOG_ONLY" : `<${m.id}@test.invalid>` };
    },
  };
  return { SMS: d, EMAIL: d };
}

beforeAll(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  const s = await userWithRole("MANAGER");
  staff = await prisma.user.update({ where: { id: s.user.id }, data: { mobile: "01911000001", email: "manager.test@test.invalid" } });
  cust = await createCustomer(admin, { name: "Outbox Store", mobile: "01712345678", email: "outbox.store@test.invalid", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "0" }, meta);
});

describe("outbox (enqueue)", () => {
  it("queues inside the business transaction, and a rolled-back transaction leaves no message", async () => {
    const a = payment();
    expect(await queue([a])).toEqual({ queued: 1, skipped: [] });
    const r = await row(a.dedupKey);
    expect(r).toMatchObject({ status: "QUEUED", attempts: 0, recipient: "01712345678", event: "PAYMENT_RECEIVED", templateCode: "PAYMENT_RECEIVED", subject: null });
    expect(r.body).toBe("Dear Test Store, we received ৳500.00 on 15-12-2026 (receipt MR-TEST-1). Balance due: ৳1,000.00. Thank you. Test Distribution Ltd");

    const b = payment();
    await expect(withTx(async (tx) => { await enqueueMessages(tx, [b]); throw new Error("posting failed"); })).rejects.toThrow("posting failed");
    expect(await prisma.messageLog.count({ where: { dedupKey: b.dedupKey } })).toBe(0);
  });

  it("queues one message per key: the same event twice is skipped as already queued", async () => {
    const a = payment();
    await queue([a]);
    expect(await queue([{ ...a, values: { ...a.values, amount: "৳9.00" } }])).toEqual({ queued: 0, skipped: [{ dedupKey: a.dedupKey, reason: "already queued" }] });
    expect(await prisma.messageLog.count({ where: { dedupKey: a.dedupKey } })).toBe(1);
  });

  it("skips e-mail when SMTP is not configured (OD-19), invalid recipients, and switched-off templates", async () => {
    setEmailConfigured(false);
    const e1 = payment({ channel: "EMAIL", recipient: "outbox.store@test.invalid" });
    const bad = payment({ recipient: "0123" });
    const noMail = payment({ channel: "EMAIL", recipient: null });
    expect((await queue([e1, bad])).skipped).toEqual([
      { dedupKey: e1.dedupKey, reason: "e-mail not configured" },
      { dedupKey: bad.dedupKey, reason: "no valid mobile" },
    ]);
    setEmailConfigured(true);
    expect(await queue([e1, noMail])).toEqual({ queued: 1, skipped: [{ dedupKey: noMail.dedupKey, reason: "no e-mail address" }] });
    expect((await row(e1.dedupKey)).subject).toBe("Payment received: MR-TEST-1");

    const tpl = await prisma.messageTemplate.findFirstOrThrow({ where: { event: "PAYMENT_RECEIVED", channel: "SMS" } });
    await withTx((tx) => tx.messageTemplate.update({ where: { id: tpl.id }, data: { isActive: false, updatedById: admin.user.id } }));
    try {
      const off = payment();
      expect(await queue([off])).toEqual({ queued: 0, skipped: [{ dedupKey: off.dedupKey, reason: "template off" }] });
    } finally {
      await withTx((tx) => tx.messageTemplate.update({ where: { id: tpl.id }, data: { isActive: true, updatedById: admin.user.id } }));
    }
  });

  it("never fails the business transaction: a message the database refuses is skipped and the posting commits", async () => {
    const good = payment();
    const refused = payment({ dedupKey: "WRONG_PREFIX:x" }); // the check constraint refuses this key
    const out = await withTx(async (tx) => {
      const r = await enqueueMessages(tx, [good, refused]);
      await tx.customer.update({ where: { id: cust.id }, data: { address: "Committed after a refused message" } });
      return r;
    });
    expect(out.queued).toBe(0);
    expect(out.skipped.map((s) => s.reason)).toEqual(["could not queue", "could not queue"]);
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: cust.id } })).address).toBe("Committed after a refused message");
    expect(await prisma.messageLog.count({ where: { dedupKey: good.dedupKey } })).toBe(0);
  });
});

describe("settings", () => {
  it("accepts the new messaging switches and refuses the invoice ones, which are not in Phase 5 (OD-22)", async () => {
    await updateSettings(admin, { "notify.emailPayment": true, "notify.lowStockSms": true, "messaging.reminderRepeatDays": 14 }, meta);
    const s = await getSettings();
    expect([s["notify.emailPayment"], s["notify.lowStockSms"], s["messaging.reminderRepeatDays"]]).toEqual([true, true, 14]);
    for (const k of ["notify.smsInvoice", "notify.emailInvoice"]) {
      const e = await updateSettings(admin, { [k]: true }, meta).then(() => null, (x) => x as { code: string; details?: { fieldErrors?: Record<string, string[]> } });
      expect(e?.code).toBe("VALIDATION_ERROR");
      expect(JSON.stringify(e)).toContain("Not available in Phase 5");
      expect((await getSettings())[k as "notify.smsInvoice"]).toBe(false);
    }
    await updateSettings(admin, { "notify.emailPayment": false, "notify.lowStockSms": false, "messaging.reminderRepeatDays": 7 }, meta);
  });
});

describe("database guards", () => {
  it("refuses unattested writes, deletes, truncation and changes to what was queued", async () => {
    const a = payment();
    await queue([a]);
    const id = (await row(a.dedupKey)).id;
    expect(await fail(prisma.messageLog.create({ data: { event: "PAYMENT_RECEIVED", channel: "SMS", recipient: "01712345678", body: "x", templateCode: "PAYMENT_RECEIVED", dedupKey: key(), customerId: cust.id } }))).toContain("DMS_APP_ONLY");
    expect(await fail(prisma.messageLog.update({ where: { id }, data: { status: "SENDING", attempts: 1, claimedAt: new Date() } }))).toContain("DMS_APP_ONLY");
    expect(await sqlFail(`UPDATE "sms_logs" SET "body" = 'changed' WHERE "id" = '${id}'`)).toContain("DMS_IMMUTABLE");
    expect(await sqlFail(`UPDATE "sms_logs" SET "recipient" = '01799999999' WHERE "id" = '${id}'`)).toContain("DMS_IMMUTABLE");
    expect(await sqlFail(`DELETE FROM "sms_logs" WHERE "id" = '${id}'`)).toContain("DMS_IMMUTABLE");
    expect(await sqlFail(`TRUNCATE "sms_logs"`)).toContain("DMS_IMMUTABLE");
    expect(await sqlFail(`UPDATE "sms_logs" SET "status" = 'SENT', "sentAt" = now(), "providerRef" = 'x', "attempts" = 1 WHERE "id" = '${id}'`)).toContain("DMS_MESSAGE_INVALID");
    expect(await sqlFail(`INSERT INTO "sms_logs" ("id","event","channel","recipient","body","templateCode","dedupKey","customerId","status") VALUES ('x1','PAYMENT_RECEIVED','SMS','01712345678','b','PAYMENT_RECEIVED','PAYMENT_RECEIVED:x1','${cust.id}','SENT')`)).toContain("DMS_MESSAGE_INVALID");
    // a low-stock message goes to a user, a customer message to a customer
    expect(await sqlFail(`INSERT INTO "sms_logs" ("id","event","channel","recipient","body","templateCode","dedupKey","customerId") VALUES ('x2','LOW_STOCK','SMS','01712345678','b','LOW_STOCK','LOW_STOCK:x2','${cust.id}')`)).toContain("sms_logs_recipient_kind");
  });

  it("keeps templates fixed per event and channel; only the application changes their text, recording the editor", async () => {
    const t = await prisma.messageTemplate.findFirstOrThrow({ where: { event: "LOW_STOCK", channel: "SMS" } });
    expect(await fail(prisma.messageTemplate.update({ where: { id: t.id }, data: { body: "x", updatedById: admin.user.id } }))).toContain("DMS_APP_ONLY");
    expect(await sqlFail(`UPDATE "message_templates" SET "body" = 'x' WHERE "id" = '${t.id}'`)).toContain("records its editor");
    expect(await sqlFail(`UPDATE "message_templates" SET "channel" = 'EMAIL', "updatedById" = '${admin.user.id}' WHERE "id" = '${t.id}'`)).toContain("DMS_IMMUTABLE");
    expect(await sqlFail(`DELETE FROM "message_templates" WHERE "id" = '${t.id}'`)).toContain("DMS_IMMUTABLE");
    expect(await sqlFail(`INSERT INTO "message_templates" ("id","code","event","channel","body","updatedAt") VALUES ('t9','LOW_STOCK','LOW_STOCK','SMS','x',now())`)).toContain("DMS_IMMUTABLE");
    expect(await sqlFail(`TRUNCATE "message_templates" CASCADE`)).toContain("DMS_IMMUTABLE");
    expect(await prisma.messageTemplate.count()).toBe(6);
  });

  it("keeps reminder batches as written", async () => {
    const b = await withTx((tx) => tx.messageBatch.create({ data: { batchNo: "MSG-TEST-1", channels: ["SMS"], filters: {}, queuedCount: 0, skippedCount: 0, skipped: [], createdById: admin.user.id } }));
    expect(await fail(prisma.messageBatch.create({ data: { batchNo: "MSG-TEST-2", channels: ["SMS"], filters: {}, queuedCount: 0, skippedCount: 0, skipped: [], createdById: admin.user.id } }))).toContain("DMS_APP_ONLY");
    expect(await sqlFail(`UPDATE "message_batches" SET "queuedCount" = 5 WHERE "id" = '${b.id}'`)).toContain("DMS_IMMUTABLE");
    expect(await sqlFail(`DELETE FROM "message_batches" WHERE "id" = '${b.id}'`)).toContain("DMS_IMMUTABLE");
    expect(await sqlFail(`TRUNCATE "message_batches" CASCADE`)).toContain("DMS_IMMUTABLE");
  });
});

describe("worker", () => {
  it("sends SMS through the log-only driver: the log line masks the mobile and holds no text (P5-Q15)", async () => {
    const a = payment({ recipient: "01712345678" });
    await queue([a]);
    const lines: string[] = [];
    const drivers = defaultDrivers({}, { log: (l) => lines.push(l) });
    const r = await runRound(drivers, new Date(), 500);
    expect(r.failed).toBe(0);
    const m = await row(a.dedupKey);
    expect(m).toMatchObject({ status: "SENT", providerRef: "LOG_ONLY", attempts: 1, claimedAt: null });
    expect(m.sentAt).toBeInstanceOf(Date);
    const line = lines.find((l) => l.includes(m.id))!;
    expect(line).toContain("017••••5678");
    expect(line).toContain("not sent");
    expect(line).not.toContain("01712345678");
    expect(line).not.toContain("Test Store");
    // a sent message never changes again
    expect(await sqlFail(`UPDATE "sms_logs" SET "status" = 'QUEUED', "sentAt" = NULL, "providerRef" = NULL WHERE "id" = '${m.id}'`)).toContain("DMS_MESSAGE_INVALID");
  });

  it("refuses to build drivers for any SMS driver but log", () => {
    expect(() => defaultDrivers({ SMS_DRIVER: "twilio" })).toThrow(MessagingConfigError);
  });

  it("sends e-mail through SMTP when configured (in-memory transport) and opens no transport without SMTP_HOST", async () => {
    setEmailConfigured(true);
    const a = payment({ channel: "EMAIL", recipient: "outbox.store@test.invalid" });
    await queue([a]);
    const sentMail: string[] = [];
    let built = 0;
    const factory = () => { built += 1; const t = nodemailer.createTransport({ jsonTransport: true }); const send = t.sendMail.bind(t); t.sendMail = (async (o: object) => { const info = await send(o); sentMail.push(String(info.message)); return info; }) as typeof t.sendMail; return t; };
    const drivers: Drivers = { SMS: logSmsDriver(() => undefined), EMAIL: smtpEmailDriver(process.env, factory) };
    await runRound(drivers, new Date(), 500);
    expect(built).toBe(1);
    const m = await row(a.dedupKey);
    expect(m.status).toBe("SENT");
    const mail = JSON.parse(sentMail.find((s) => s.includes("Payment received: MR-TEST-1"))!);
    expect(mail.to[0].address).toBe("outbox.store@test.invalid");
    expect(mail.from.address).toBe("no-reply@test.invalid");
    expect(mail.text).toContain("We received your payment of ৳500.00");

    let calls = 0;
    const none = smtpEmailDriver({}, () => { calls += 1; return nodemailer.createTransport({ jsonTransport: true }); });
    expect(calls).toBe(0);
    await expect(none.send({ id: "x", event: "PAYMENT_RECEIVED", channel: "EMAIL", recipient: "a@test.invalid", subject: "s", body: "b" })).rejects.toThrow("E-mail is not configured");
  });

  it("retries after 1, 2, 4, 8 minutes, then fails after the fifth attempt with a sanitised reason and one audit row (OD-23)", async () => {
    const a = payment();
    await queue([a]);
    const id = (await row(a.dedupKey)).id;
    const error = Object.assign(new Error(`535 Authentication failed for ${SMTP_ENV.SMTP_USER} with ${SMTP_ENV.SMTP_PASSWORD} at ${SMTP_ENV.SMTP_HOST}`), { code: "EAUTH" });
    process.env.SMTP_PASSWORD = SMTP_ENV.SMTP_PASSWORD;
    process.env.SMTP_USER = SMTP_ENV.SMTP_USER;
    const drivers = testDrivers({ failIds: new Set([id]), error });
    let t = Date.now();
    for (const [attempt, wait] of [[1, 1], [2, 2], [3, 4], [4, 8]] as const) {
      await runRound(drivers, new Date(t), 500);
      const m = await row(a.dedupKey);
      expect(m).toMatchObject({ status: "QUEUED", attempts: attempt, claimedAt: null });
      expect(m.nextAttemptAt.getTime()).toBe(t + wait * MIN);
      // not due before its time
      expect((await claimDue(new Date(t + wait * MIN - 1000), 500)).some((c) => c.id === id)).toBe(false);
      t += wait * MIN;
    }
    await runRound(drivers, new Date(t), 500);
    const m = await row(a.dedupKey);
    expect(m).toMatchObject({ status: "FAILED", attempts: 5, attemptLimit: 5 });
    expect(m.error).toBe("EAUTH: 535 Authentication failed for [redacted] with [redacted] at [host]");
    const audits = await prisma.auditLog.findMany({ where: { entity: "MessageLog", entityId: id } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: "MESSAGE_FAILED", userId: null });
    const text = JSON.stringify(audits[0]);
    for (const leak of [SMTP_ENV.SMTP_PASSWORD, SMTP_ENV.SMTP_USER, SMTP_ENV.SMTP_HOST, "01712345678", "Test Store"]) {
      expect(text).not.toContain(leak);
      expect(JSON.stringify(m)).not.toContain(SMTP_ENV.SMTP_PASSWORD);
    }
    // a failed message is never claimed again by itself …
    expect((await claimDue(new Date(t + 24 * 60 * MIN), 500)).some((c) => c.id === id)).toBe(false);
    // … and is queued again only with its attempts kept and five more allowed (OD-21; the service comes in Step 7c)
    expect(await sqlFail(`UPDATE "sms_logs" SET "status" = 'QUEUED', "attempts" = 0 WHERE "id" = '${id}'`)).toContain("DMS_MESSAGE_INVALID");
    await withTx((tx) => tx.messageLog.update({ where: { id }, data: { status: "QUEUED", attemptLimit: 10, nextAttemptAt: new Date(t) } }));
    await runRound(testDrivers(), new Date(t), 500);
    expect(await row(a.dedupKey)).toMatchObject({ status: "SENT", attempts: 6, attemptLimit: 10 });
  });

  it("does not send to a customer who opted out of the channel while the message waited (OD-32)", async () => {
    const c = await createCustomer(admin, { name: "Changed Mind Store", mobile: "01712345679", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "0" }, meta);
    const [waiting, retried, alert] = [payment({ customerId: c.id }), payment({ customerId: c.id }), payment()];
    await queue([retried]);
    const r = await row(retried.dedupKey);
    await runRound(testDrivers({ failIds: new Set([r.id]) })); // one failed attempt, waiting for its retry
    await queue([waiting, alert]);
    await prisma.customer.update({ where: { id: c.id }, data: { smsOptOut: true } });
    const sent: string[] = [];
    await runRound(testDrivers({ sent }), new Date(Date.now() + 2 * MIN));
    for (const k of [waiting, retried]) {
      const m = await row(k.dedupKey);
      expect(sent).not.toContain(m.id);
      expect(m).toMatchObject({ status: "FAILED", error: "Not sent: the customer has opted out of this channel", sentAt: null, claimedAt: null });
      expect(await prisma.auditLog.count({ where: { entityId: m.id, action: "MESSAGE_FAILED" } })).toBe(1);
    }
    expect((await row(alert.dedupKey)).status).toBe("SENT"); // other customers are not affected
  });

  it("never lets two workers claim the same message", async () => {
    const drafts = Array.from({ length: 30 }, () => payment());
    await queue(drafts);
    const ids = new Set((await prisma.messageLog.findMany({ where: { dedupKey: { in: drafts.map((d) => d.dedupKey) } }, select: { id: true } })).map((r) => r.id));
    const now = new Date();
    const [x, y, z] = await Promise.all([claimDue(now, 12), claimDue(now, 12), claimDue(now, 12)]);
    const all = [...x, ...y, ...z].map((c) => c.id);
    expect(new Set(all).size).toBe(all.length);
    const mine = all.filter((i) => ids.has(i));
    // whatever is left is claimed by the next round, once
    const rest = (await claimDue(now, 500)).map((c) => c.id).filter((i) => ids.has(i));
    expect(new Set([...mine, ...rest]).size).toBe(30);
    expect(mine.length + rest.length).toBe(30);
    const sent: string[] = [];
    for (const c of await prisma.messageLog.findMany({ where: { id: { in: [...ids] } } })) {
      await deliver(testDrivers({ sent }), { id: c.id, event: c.event, channel: c.channel, recipient: c.recipient, subject: c.subject, body: c.body, attempts: c.attempts, attemptLimit: c.attemptLimit });
    }
    expect(new Set(sent).size).toBe(30);
    expect(await prisma.messageLog.count({ where: { id: { in: [...ids] }, status: "SENT", attempts: 1 } })).toBe(30);
  });

  it("queues a message again when a worker stopped while sending it, or fails it when no attempt is left", async () => {
    const a = payment();
    await queue([a]);
    const now = Date.now();
    const [c] = (await claimDue(new Date(now), 500)).filter((x) => x.attempts === 1 && x.recipient === "01712345678");
    expect(c).toBeDefined();
    expect(await reclaimStale(new Date(now + 9 * MIN))).toBe(0);
    expect(await reclaimStale(new Date(now + 11 * MIN))).toBeGreaterThanOrEqual(1);
    expect(await prisma.messageLog.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ status: "QUEUED", attempts: 1, claimedAt: null, error: "Worker stopped while sending; queued again" });
    // with no attempt left the stale message fails, with one audit row
    await withTx((tx) => tx.$executeRawUnsafe(`UPDATE "sms_logs" SET "status" = 'SENDING', "attempts" = 2, "claimedAt" = '2000-01-01' WHERE "id" = '${c.id}'`));
    for (let i = 3; i <= 5; i += 1) {
      await withTx((tx) => tx.$executeRawUnsafe(`UPDATE "sms_logs" SET "status" = 'QUEUED', "claimedAt" = NULL WHERE "id" = '${c.id}'`));
      await withTx((tx) => tx.$executeRawUnsafe(`UPDATE "sms_logs" SET "status" = 'SENDING', "attempts" = ${i}, "claimedAt" = '2000-01-01' WHERE "id" = '${c.id}'`));
    }
    await reclaimStale(new Date());
    expect(await prisma.messageLog.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ status: "FAILED", attempts: 5, error: "Worker stopped while sending; no attempt left" });
    expect(await prisma.auditLog.count({ where: { entity: "MessageLog", entityId: c.id, action: "MESSAGE_FAILED" } })).toBe(1);
  });

  it("db:verify passes on all of this and reports a disabled messaging guard", async () => {
    // a low-stock message to staff, sent
    const low = { event: "LOW_STOCK" as const, channel: "SMS" as const, recipient: staff.mobile, userId: staff.id, dedupKey: key("LOW_STOCK"), values: { product_code: "P-1", product_name: "Soap", qty: "2", min_stock: "5", unit: "pcs", company: "Test Distribution Ltd" } };
    expect((await queue([low])).queued).toBe(1);
    await runRound(testDrivers(), new Date(Date.now() + 60 * MIN), 500);
    const url = process.env.DATABASE_URL!;
    const ok = await runChecks(url);
    expect(ok.filter((r) => !r.ok)).toEqual([]);
    await ownerDb.$executeRawUnsafe(`ALTER TABLE "sms_logs" DISABLE TRIGGER "sms_logs_guard"`);
    try {
      const failed = (await runChecks(url)).filter((r) => !r.ok);
      expect(failed.map((f) => f.problems)).toEqual([["trigger sms_logs_guard on sms_logs is missing or disabled"]]);
    } finally {
      await ownerDb.$executeRawUnsafe(`ALTER TABLE "sms_logs" ENABLE TRIGGER "sms_logs_guard"`);
    }
  });
});
