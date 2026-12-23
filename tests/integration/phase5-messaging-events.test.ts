/**
 * Phase 5 Step 7b — the three messaging events, template editing and customer opt-out (docs/PHASE5_STEP7_PLAN.md
 * §5, §6, §7; P5-Q16; OD-22). Messages are only queued here: nothing is sent (SMS is log-only, e-mail is not
 * configured unless a test sets a dummy SMTP host, and no worker runs).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ownerDb } from "../owner-db";
import { createCustomer, updateCustomer } from "@/server/modules/customers/service";
import { createSale, postSale } from "@/server/modules/sales/service";
import { createCollection } from "@/server/modules/sales/collections";
import { createRep } from "@/server/modules/sr/service";
import { setCustomerRep } from "@/server/modules/sr/assignments";
import { createFieldCollection, postFieldCollection } from "@/server/modules/sr/field-collections";
import { createAdjustment, decideAdjustment, submitAdjustment } from "@/server/modules/stock/service";
import { updateSettings } from "@/server/modules/settings/service";
import { previewReminders, queueReminders, MAX_BATCH } from "@/server/modules/messaging/reminders";
import { listTemplates, updateTemplate } from "@/server/modules/messaging/templates";
import { runChecks } from "../../scripts/verify-ledgers";
import { addDaysISO, todayISO } from "@/lib/dates";
import { GET as templatesGet } from "@/app/api/v1/messaging/templates/route";
import { PATCH as templatePatch } from "@/app/api/v1/messaging/templates/[id]/route";
import { GET as batchesGet, POST as remindersPost } from "@/app/api/v1/messaging/reminders/route";
import { POST as previewPost } from "@/app/api/v1/messaging/reminders/preview/route";
import { fundAccount, freshDb, makeSellable, meta, receiveStock, superAdmin, userWithCustomRole, userWithRole } from "../helpers";
import { call as rawCall } from "../http";
import type { AuthContext } from "@/server/auth/session";

let keyN = 0;
const call: typeof rawCall = (route, path, who, o = {}) => rawCall(route, path, who, o.method && o.method !== "GET" ? { idempotencyKey: `m-${Date.now()}-${++keyN}`, ...o } : o);
const fail = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as Error).message; } throw new Error("expected a refusal"); };
const ledgersOk = async () => expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);

const SMTP_ENV = { SMTP_HOST: "smtp.test.invalid", SMTP_PORT: "587", SMTP_FROM: "DMS Test <no-reply@test.invalid>" };
const saved = Object.fromEntries(Object.keys(SMTP_ENV).map((k) => [k, process.env[k]]));
const emailOn = () => Object.assign(process.env, SMTP_ENV);
afterEach(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

const TODAY = todayISO();
const D30 = addDaysISO(TODAY, -30); // invoices old enough to be overdue
let admin: AuthContext;
let cashId: string;
let soap: { id: string };
let tea: { id: string }; // sold only on back dates, for due reminders (stock back-dating rule)
let dealer: { id: string };
const on = (keys: string[], value = true) => updateSettings(admin, Object.fromEntries(keys.map((k) => [k, value])), meta);

async function invoice(customerId: string, qty: string, date = TODAY, paid = "0", productId = soap.id) {
  const s = await createSale(admin, { date, customerId, channel: "WHOLESALE", items: [{ productId, qty }] }, meta);
  await postSale(admin, s.id, paid !== "0" ? { paidAmount: paid, moneyAccountId: cashId } : {}, meta);
  return s.id;
}
const msgs = (where: object = {}) => prisma.messageLog.findMany({ where, orderBy: [{ createdAt: "asc" }, { channel: "asc" }] });

beforeAll(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  await prisma.user.update({ where: { id: admin.user.id }, data: { mobile: "01711000009", email: "admin.test@test.invalid" } });
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cashId, "10000", addDaysISO(TODAY, -60));
  soap = await makeSellable({ name: "Soap", wholesale: "100", retail: "110", minStock: "10" });
  await receiveStock(soap.id, "200", "80", addDaysISO(TODAY, -60));
  tea = await makeSellable({ name: "Tea", wholesale: "100", retail: "110" });
  await receiveStock(tea.id, "50", "80", addDaysISO(TODAY, -60));
  dealer = await createCustomer(admin, { name: "Karim Traders", mobile: "01812345678", email: "karim.traders@test.invalid", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "1000000" }, meta);
});

describe("payment received (office and field collections)", () => {
  beforeEach(() => prisma.$executeRawUnsafe(`UPDATE "system_settings" SET "value" = 'false' WHERE "key" IN ('notify.smsPayment','notify.emailPayment')`));

  it("is off by default; switched on, an office collection queues one SMS with the receipt, amount and balance after it", async () => {
    await invoice(dealer.id, "10"); // ৳1,000 due
    const c0 = await createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "100" }, meta);
    expect(await msgs({ entityId: c0.id })).toEqual([]);

    await on(["notify.smsPayment"]);
    const c = await createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "300" }, meta);
    const [m, ...rest] = await msgs({ entityId: c.id });
    expect(rest).toEqual([]);
    expect(m).toMatchObject({ event: "PAYMENT_RECEIVED", channel: "SMS", status: "QUEUED", recipient: "01812345678", entity: "SalesPayment", customerId: dealer.id, createdById: admin.user.id, dedupKey: `PAYMENT_RECEIVED:${c.id}:SMS`, batchId: null });
    const dmy = TODAY.split("-").reverse().join("-");
    expect(m.body).toBe(`Dear Karim Traders, we received ৳ 300.00 on ${dmy} (receipt ${c.receiptNo}). Balance due: ৳ 600.00. Thank you. ${(await prisma.company.findFirstOrThrow()).name}`);
  });

  it("e-mail is queued only when e-mail is configured; a customer who opted out of a channel gets nothing on it", async () => {
    await on(["notify.smsPayment", "notify.emailPayment"]);
    const c1 = await createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "11" }, meta);
    expect((await msgs({ entityId: c1.id })).map((m) => m.channel)).toEqual(["SMS"]); // e-mail not configured

    emailOn();
    const c2 = await createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "12" }, meta);
    const e = (await msgs({ entityId: c2.id })).find((m) => m.channel === "EMAIL")!;
    expect(e).toMatchObject({ recipient: "karim.traders@test.invalid", subject: `Payment received: ${c2.receiptNo}` });

    const before = await prisma.customer.findUniqueOrThrow({ where: { id: dealer.id } });
    await updateCustomer(admin, dealer.id, { name: before.name, mobile: before.mobile, email: before.email, type: before.type, defaultTier: before.defaultTier, creditLimit: before.creditLimit.toString(), smsOptOut: true }, meta);
    const c3 = await createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "13" }, meta);
    expect((await msgs({ entityId: c3.id })).map((m) => m.channel)).toEqual(["EMAIL"]);
    await updateCustomer(admin, dealer.id, { name: before.name, mobile: before.mobile, email: before.email, type: before.type, defaultTier: before.defaultTier, creditLimit: before.creditLimit.toString(), smsOptOut: false }, meta);
  });

  it("a payment taken at the sale is part of the invoice: no payment message; the walk-in customer is never messaged", async () => {
    await on(["notify.smsPayment"]);
    const n = await prisma.messageLog.count();
    await invoice(dealer.id, "2", TODAY, "200");
    const walkIn = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
    const w = await createSale(admin, { date: TODAY, customerId: walkIn.id, channel: "RETAIL", items: [{ productId: soap.id, qty: "1" }] }, meta);
    await postSale(admin, w.id, { paidAmount: "110", moneyAccountId: cashId }, meta); // cash sale: its payment is taken at the sale
    expect(await prisma.messageLog.count()).toBe(n);
  });

  it("a posted field collection queues the message for its money receipt", async () => {
    await on(["notify.smsPayment"]);
    const rep = await createRep(admin, { name: "Kamal", type: "SR", mobile: "01911000001" }, meta);
    const shop = await createCustomer(admin, { name: "Rahim Store", mobile: "01811000001", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "1000000" }, meta);
    await setCustomerRep(admin, shop.id, { repId: rep.id, reason: "Route 1" }, meta);
    await invoice(shop.id, "5");
    const acc = await userWithRole("ACCOUNTANT");
    const fc = await createFieldCollection(acc.auth, { date: TODAY, customerId: shop.id, amount: "200" }, meta);
    expect(await prisma.messageLog.count({ where: { customerId: shop.id } })).toBe(0); // not before posting
    await postFieldCollection(admin, fc.id, meta);
    const [m] = await msgs({ customerId: shop.id });
    expect(m).toMatchObject({ event: "PAYMENT_RECEIVED", channel: "SMS", recipient: "01811000001", status: "QUEUED" });
    expect(m.body).toContain("Balance due: ৳ 300.00");
  });

  it("a failure while queueing never fails the collection", async () => {
    await on(["notify.smsPayment"]);
    await ownerDb.$executeRawUnsafe(`ALTER TABLE "sms_logs" DISABLE TRIGGER USER`);
    await ownerDb.$executeRawUnsafe(`ALTER TABLE "sms_logs" ADD CONSTRAINT "t_block" CHECK ("event" <> 'PAYMENT_RECEIVED') NOT VALID`);
    try {
      const c = await createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "5" }, meta);
      expect(await prisma.salesPayment.count({ where: { id: c.id } })).toBe(1);
      expect(await prisma.messageLog.count({ where: { entityId: c.id } })).toBe(0);
    } finally {
      await ownerDb.$executeRawUnsafe(`ALTER TABLE "sms_logs" DROP CONSTRAINT "t_block"`);
      await ownerDb.$executeRawUnsafe(`ALTER TABLE "sms_logs" ENABLE TRIGGER USER`);
    }
    await ledgersOk();
  });
});

describe("low stock", () => {
  it("in-app only by default; with SMS / e-mail on, staff who can view stock get one per document, product and channel", async () => {
    const kg = await makeSellable({ name: "Rice", wholesale: "60", retail: "65", minStock: "5" });
    await receiveStock(kg.id, "8", "50", addDaysISO(TODAY, -60));
    const sale = async (qty: string) => {
      const s = await createSale(admin, { date: TODAY, customerId: dealer.id, channel: "WHOLESALE", items: [{ productId: kg.id, qty }] }, meta);
      await postSale(admin, s.id, {}, meta);
      return s.id;
    };
    await sale("4"); // 8 → 4: crosses 5
    expect(await prisma.messageLog.count({ where: { event: "LOW_STOCK" } })).toBe(0);
    expect(await prisma.notification.count({ where: { title: { contains: "Rice" } } })).toBeGreaterThan(0);
    await receiveStock(kg.id, "10", "50", TODAY); // back above

    const mgr = await userWithRole("MANAGER"); // stock:VIEW
    await prisma.user.update({ where: { id: mgr.user.id }, data: { mobile: "01911000002", email: null } });
    const cashier = await userWithCustomRole("NOSTOCK", [["sales", "VIEW"]]);
    await prisma.user.update({ where: { id: cashier.user.id }, data: { mobile: "01911000003" } });
    await on(["notify.lowStockSms", "notify.lowStockEmail"]);
    emailOn();
    const s2 = await sale("10"); // 14 → 4
    const rows = await msgs({ event: "LOW_STOCK", entityId: s2 });
    const got = rows.map((m) => [m.userId, m.channel, m.recipient]).sort();
    expect(got).toEqual([[admin.user.id, "EMAIL", "admin.test@test.invalid"], [admin.user.id, "SMS", "01711000009"], [mgr.user.id, "SMS", "01911000002"]].sort());
    expect(rows.every((m) => m.entity === "Sale" && m.customerId === null && m.dedupKey.startsWith(`LOW_STOCK:Sale:${s2}:${kg.id}:`))).toBe(true);
    expect(rows.find((m) => m.channel === "SMS")!.body).toContain("Rice");
    expect(rows.some((m) => m.userId === cashier.user.id)).toBe(false);
  });

  it("an approved stock adjustment that crosses the minimum queues alerts too", async () => {
    await on(["notify.lowStockSms"]);
    const oil = await makeSellable({ name: "Oil", wholesale: "150", retail: "160", minStock: "3" });
    await receiveStock(oil.id, "5", "120", addDaysISO(TODAY, -60));
    const maker = await userWithRole("DATA_ENTRY_OPERATOR");
    const a = await createAdjustment(maker.auth, { date: TODAY, reason: "DAMAGE", items: [{ productId: oil.id, qty: "-3" }] }, meta);
    await submitAdjustment(maker.auth, a.id, meta);
    await decideAdjustment(admin, a.id, "APPROVED", null, meta);
    const rows = await msgs({ event: "LOW_STOCK", entityId: a.id });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((m) => m.entity === "StockAdjustment" && m.channel === "SMS")).toBe(true);
  });
});

describe("due reminders", () => {
  let late: { id: string };
  let fresh: { id: string };
  let optOut: { id: string };
  let noMail: { id: string };
  beforeAll(async () => {
    const mk = (name: string, mobile: string, email: string | null) => createCustomer(admin, { name, mobile, email, type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "1000000" }, meta);
    late = await mk("Late Store", "01812000001", "late.store@test.invalid");
    fresh = await mk("Fresh Store", "01812000002", "fresh.store@test.invalid");
    optOut = await mk("Quiet Store", "01812000003", "quiet.store@test.invalid");
    noMail = await mk("Nomail Store", "01812000004", null);
    await invoice(late.id, "3", D30, "0", tea.id); // ৳300, 30 days
    await invoice(optOut.id, "1", D30, "0", tea.id);
    await invoice(noMail.id, "1", D30, "0", tea.id);
    await invoice(fresh.id, "2", addDaysISO(TODAY, -2), "0", tea.id); // ৳200, 2 days
    const q = await prisma.customer.findUniqueOrThrow({ where: { id: optOut.id } });
    await updateCustomer(admin, optOut.id, { name: q.name, mobile: q.mobile, email: q.email, type: q.type, defaultTier: q.defaultTier, creditLimit: q.creditLimit.toString(), smsOptOut: true, emailOptOut: true }, meta);
  });

  it("preview: overdue days default to the setting; each customer and channel will send or is skipped with a reason; nothing is queued", async () => {
    emailOn();
    const n = await prisma.messageLog.count();
    const p = await previewReminders(admin, { channels: ["SMS", "EMAIL"] });
    expect(p.filters.overdueDays).toBe(7);
    const mine = p.lines.filter((l) => [late.id, fresh.id, optOut.id, noMail.id].includes(l.customerId));
    const by = (id: string) => mine.filter((l) => l.customerId === id).map((l) => [l.channel, l.status, l.reason]);
    expect(by(fresh.id)).toEqual([]); // 2 days: not overdue yet
    expect(by(late.id)).toEqual([["EMAIL", "send", null], ["SMS", "send", null]]);
    expect(by(optOut.id)).toEqual([["EMAIL", "skip", "opted out"], ["SMS", "skip", "opted out"]]);
    expect(by(noMail.id)).toEqual([["EMAIL", "skip", "no e-mail address"], ["SMS", "send", null]]);
    expect(mine.find((l) => l.customerId === late.id)).toMatchObject({ due: "300.00", oldestDueDate: D30, overdueDays: 30 });
    expect((await previewReminders(admin, { channels: ["SMS"], overdueDays: 1 })).lines.some((l) => l.customerId === fresh.id)).toBe(true);
    expect((await previewReminders(admin, { channels: ["SMS"], minDue: "250" })).lines.map((l) => l.customerId)).not.toContain(noMail.id);
    // Empty form fields mean "not given": the overdue setting (not 0 days) and no minimum.
    const blankForm = await previewReminders(admin, { channels: ["SMS"], areaId: "", repId: "", overdueDays: "", minDue: "" });
    expect(blankForm.filters).toMatchObject({ overdueDays: 7, minDue: null, areaId: null, repId: null });
    expect(await fail(previewReminders(admin, { channels: ["SMS"], overdueDays: "abc" }))).toMatch(/whole days/);
    expect(await fail(previewReminders(admin, { channels: ["SMS"], minDue: "-5" }))).toMatch(/Enter an amount/);
    delete process.env.SMTP_HOST;
    const off = await previewReminders(admin, { channels: ["EMAIL"] });
    expect(off.lines.find((l) => l.customerId === late.id)).toMatchObject({ status: "skip", reason: "e-mail not configured" });
    expect(await prisma.messageLog.count()).toBe(n);
  });

  it("queue: one MSG- batch, the counts equal the messages, audited with counts only; the repeat window skips a second batch", async () => {
    const r = await queueReminders(admin, { channels: ["SMS"], minDue: "100" }, meta);
    expect(r.batchNo).toMatch(/^MSG-\d{6}$/);
    const batch = await prisma.messageBatch.findUniqueOrThrow({ where: { id: r.id } });
    const rows = await msgs({ batchId: r.id });
    expect(rows.length).toBe(batch.queuedCount);
    expect(batch.queuedCount + batch.skippedCount).toBe(r.lines.length);
    const late1 = rows.find((m) => m.customerId === late.id)!;
    expect(late1).toMatchObject({ event: "DUE_REMINDER", channel: "SMS", entity: "MessageBatch", entityId: r.id, status: "QUEUED" });
    expect(late1.body).toContain("৳ 300.00");
    expect(late1.body).toContain("30");
    const a = await prisma.auditLog.findFirstOrThrow({ where: { action: "QUEUE", entityId: r.id } });
    const text = JSON.stringify(a.after);
    expect(text).not.toContain("Late Store");
    expect(text).not.toContain("300");
    expect(a.after).toMatchObject({ batchNo: r.batchNo, queued: batch.queuedCount });

    const again = await previewReminders(admin, { channels: ["SMS"], minDue: "100" });
    expect(again.lines.find((l) => l.customerId === late.id)).toMatchObject({ status: "skip", reason: "reminded recently" });
    expect(await fail(queueReminders(admin, { channels: ["SMS"], minDue: "100" }, meta))).toMatch(/No customer in this selection/);
    await updateSettings(admin, { "messaging.reminderRepeatDays": 1 }, meta);
    await ownerDb.$executeRawUnsafe(`ALTER TABLE "sms_logs" DISABLE TRIGGER USER`);
    await prisma.$executeRawUnsafe(`UPDATE "sms_logs" SET "createdAt" = now() - interval '2 days' WHERE "batchId" = '${r.id}'`);
    await ownerDb.$executeRawUnsafe(`ALTER TABLE "sms_logs" ENABLE TRIGGER USER`);
    expect((await previewReminders(admin, { channels: ["SMS"], minDue: "100" })).lines.find((l) => l.customerId === late.id)!.status).toBe("send");
    await updateSettings(admin, { "messaging.reminderRepeatDays": 7 }, meta);
    await ledgersOk();
  });

  it("area and SR filters; at most 500 customers per batch", async () => {
    const rep = await prisma.salesRepresentative.findFirstOrThrow();
    const p = await previewReminders(admin, { channels: ["SMS"], repId: rep.id, overdueDays: 0 });
    const assigned = new Set((await prisma.customerRepAssignment.findMany({ where: { repId: rep.id, endedAt: null } })).map((x) => x.customerId));
    expect(p.lines.every((l) => assigned.has(l.customerId))).toBe(true);
    expect((await previewReminders(admin, { channels: ["SMS"], areaId: "no-such-area" })).lines).toEqual([]);
    expect(MAX_BATCH).toBe(500);
    expect(await fail(previewReminders(admin, { channels: [] }))).toMatch(/Choose SMS, e-mail or both/);
  });

  it("permissions: messaging:CREATE and customers:VIEW; SR self-service and VIEW-only users are refused", async () => {
    const viewer = await userWithCustomRole("MSGVIEW", [["messaging", "VIEW"], ["customers", "VIEW"]]);
    expect((await call(previewPost, "/api/v1/messaging/reminders/preview", viewer, { method: "POST", body: { channels: ["SMS"] } })).status).toBe(403);
    const noCust = await userWithCustomRole("MSGNOCUST", [["messaging", "VIEW"], ["messaging", "CREATE"]]);
    expect(await fail(previewReminders(noCust.auth, { channels: ["SMS"] }))).toMatch(/customer view/);
    const sm = await userWithRole("SALES_MANAGER");
    const res = await call(previewPost, "/api/v1/messaging/reminders/preview", sm, { method: "POST", body: { channels: ["SMS"] } });
    expect(res.status).toBe(200);
    const self = { ...sm.auth, selfServiceRepId: (await prisma.salesRepresentative.findFirstOrThrow()).id } as AuthContext;
    expect(await fail(previewReminders(self, { channels: ["SMS"] }))).toMatch(/self-service/);
    expect((await call(batchesGet, "/api/v1/messaging/reminders", sm)).status).toBe(200);
    expect((await call(remindersPost, "/api/v1/messaging/reminders", viewer, { method: "POST", body: { channels: ["SMS"] } })).status).toBe(403);
  });
});

describe("templates", () => {
  it("listed with VIEW; changed with EDIT, placeholders checked, audited before / after; the event and channel never change", async () => {
    const list = await listTemplates();
    expect(list.map((t) => `${t.event}:${t.channel}`)).toEqual(["LOW_STOCK:EMAIL", "LOW_STOCK:SMS", "PAYMENT_RECEIVED:EMAIL", "PAYMENT_RECEIVED:SMS", "DUE_REMINDER:EMAIL", "DUE_REMINDER:SMS"]);
    const sms = list.find((t) => t.event === "PAYMENT_RECEIVED" && t.channel === "SMS")!;

    expect(await fail(updateTemplate(admin, sms.id, { body: "Hi {{customer_name}}, {{product_name}}", isActive: true }, meta))).toMatch(/product_name/);
    expect(await fail(updateTemplate(admin, sms.id, { body: "x".repeat(1001), isActive: true }, meta))).toMatch(/1000/);
    const email = list.find((t) => t.event === "PAYMENT_RECEIVED" && t.channel === "EMAIL")!;
    expect(await fail(updateTemplate(admin, email.id, { subject: "", body: "Hi {{customer_name}}", isActive: true }, meta))).toMatch(/subject/);

    const body = "Thanks {{customer_name}}: {{amount}} received ({{receipt_no}}). Due {{due}}. {{company}}";
    await updateTemplate(admin, sms.id, { subject: "ignored for SMS", body, isActive: true }, meta);
    const after = await prisma.messageTemplate.findUniqueOrThrow({ where: { id: sms.id } });
    expect(after).toMatchObject({ body, subject: null, updatedById: admin.user.id, event: "PAYMENT_RECEIVED", channel: "SMS" });
    const a = await prisma.auditLog.findFirstOrThrow({ where: { entity: "MessageTemplate", entityId: sms.id }, orderBy: { createdAt: "desc" } });
    expect(a.before).toMatchObject({ body: sms.body });
    expect(a.after).toMatchObject({ body });

    // Off: a collection queues no SMS for this event (an opted-in customer, setting on).
    await on(["notify.smsPayment"]);
    await updateTemplate(admin, sms.id, { body, isActive: false }, meta);
    const c = await createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "1" }, meta);
    expect(await prisma.messageLog.count({ where: { entityId: c.id, channel: "SMS" } })).toBe(0);
    await updateTemplate(admin, sms.id, { body: sms.body, isActive: true }, meta);
  });

  it("API: VIEW lists, EDIT changes, others refused", async () => {
    const viewer = await userWithCustomRole("TPLVIEW", [["messaging", "VIEW"]]);
    expect((await call(templatesGet, "/api/v1/messaging/templates", viewer)).status).toBe(200);
    const t = (await listTemplates())[0];
    expect((await call(templatePatch, `/api/v1/messaging/templates/${t.id}`, viewer, { method: "PATCH", body: { subject: t.subject, body: t.body, isActive: true }, params: { id: t.id } })).status).toBe(403);
    const mgr = await userWithRole("MANAGER"); // messaging: VIEW, CREATE, EDIT
    const r = await call(templatePatch, `/api/v1/messaging/templates/${t.id}`, mgr, { method: "PATCH", body: { subject: t.subject, body: t.body, isActive: true }, params: { id: t.id } });
    expect(r.status).toBe(200);
    const nobody = await userWithCustomRole("NOMSG", [["customers", "VIEW"]]);
    expect((await call(templatesGet, "/api/v1/messaging/templates", nobody)).status).toBe(403);
  });
});

describe("customer opt-out", () => {
  it("set on the customer form (customers:EDIT), kept when a form leaves it out, audited with before / after", async () => {
    const c = await createCustomer(admin, { name: "Optout Store", mobile: "01812000009", type: "RETAIL", defaultTier: "RETAIL", creditLimit: "0" }, meta);
    expect(c).toMatchObject({ smsOptOut: false, emailOptOut: false });
    const base = { name: c.name, mobile: c.mobile, type: c.type, defaultTier: c.defaultTier, creditLimit: "0" };
    await updateCustomer(admin, c.id, { ...base, smsOptOut: true }, meta);
    const a = await prisma.auditLog.findFirstOrThrow({ where: { entity: "Customer", entityId: c.id, action: "UPDATE" }, orderBy: { createdAt: "desc" } });
    expect([(a.before as { smsOptOut: boolean }).smsOptOut, (a.after as { smsOptOut: boolean }).smsOptOut]).toEqual([false, true]);
    await updateCustomer(admin, c.id, { ...base, name: "Optout Store 2" }, meta);
    expect(await prisma.customer.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ smsOptOut: true, emailOptOut: false, name: "Optout Store 2" });
    expect(await fail(updateCustomer(admin, c.id, { ...base, smsOptOut: "yes" }, meta))).toBeTruthy();
  });
});
