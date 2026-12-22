/**
 * Phase 5 Step 7c — delivery log, CSV, retry of a FAILED message and reminder batch detail
 * (docs/PHASE5_STEP7_PLAN.md §6, §7; OD-20, OD-21). Nothing is sent: test drivers only.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { createCustomer, updateCustomer } from "@/server/modules/customers/service";
import { createSale, postSale } from "@/server/modules/sales/service";
import { createRep } from "@/server/modules/sr/service";
import { enqueueMessages } from "@/server/modules/messaging/outbox";
import { runRound } from "@/server/modules/messaging/worker";
import type { Drivers } from "@/server/modules/messaging/drivers";
import { getBatch, queueReminders } from "@/server/modules/messaging/reminders";
import { getMessage, listMessages, logFilters, retryMessage } from "@/server/modules/messaging/log";
import { runChecks } from "../../scripts/verify-ledgers";
import { addDaysISO, todayISO } from "@/lib/dates";
import { LOG_ONLY_LABEL } from "@/lib/messaging";
import { GET as listGet } from "@/app/api/v1/messaging/messages/route";
import { GET as exportGet } from "@/app/api/v1/messaging/messages/export/route";
import { GET as messageGet } from "@/app/api/v1/messaging/messages/[id]/route";
import { POST as retryPost } from "@/app/api/v1/messaging/messages/[id]/retry/route";
import { GET as batchGet } from "@/app/api/v1/messaging/reminders/[id]/route";
import { freshDb, makeSellable, meta, receiveStock, superAdmin, userWithCustomRole, userWithRole } from "../helpers";
import { call } from "../http";
import type { AuthContext } from "@/server/auth/session";

const fail = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as Error).message; } throw new Error("expected a refusal"); };
const MOBILE = "01712345678";
const EMAIL = "rahim.store@test.invalid";
const TODAY = todayISO();
const base = { page: 1, pageSize: 25 };
const ids: Record<"logged" | "sent" | "failed" | "failedMail" | "queued", string> = { logged: "", sent: "", failed: "", failedMail: "", queued: "" };

let admin: AuthContext;
let cust: { id: string };
const savedHost = process.env.SMTP_HOST;
const savedFrom = process.env.SMTP_FROM;
const emailOn = () => Object.assign(process.env, { SMTP_HOST: "smtp.test.invalid", SMTP_FROM: "no-reply@test.invalid" });
afterEach(() => {
  if (savedHost === undefined) delete process.env.SMTP_HOST; else process.env.SMTP_HOST = savedHost;
  if (savedFrom === undefined) delete process.env.SMTP_FROM; else process.env.SMTP_FROM = savedFrom;
});

const bad = new Set<string>();
const drivers: Drivers = {
  SMS: { async send(m) { if (bad.has(m.id)) throw new Error("Gateway refused"); return { providerRef: "LOG_ONLY" }; } },
  EMAIL: { async send(m) { if (bad.has(m.id)) throw new Error("Mailbox busy"); return { providerRef: `<${m.id}@mail-server.test.invalid>` }; } },
};

async function queue(name: keyof typeof ids, channel: "SMS" | "EMAIL") {
  await withTx((tx) => enqueueMessages(tx, [{
    event: "PAYMENT_RECEIVED", channel, recipient: channel === "SMS" ? MOBILE : EMAIL, customerId: cust.id, dedupKey: `PAYMENT_RECEIVED:${name}`,
    values: { customer_name: "Rahim Store", receipt_no: `MR-${name}`, amount: "৳ 500.00", date: "15-12-2026", due: "৳ 0.00", company: "Test Distribution Ltd" },
  }]));
  ids[name] = (await prisma.messageLog.findUniqueOrThrow({ where: { dedupKey: `PAYMENT_RECEIVED:${name}` } })).id;
}

const setOptOut = async (smsOptOut: boolean) => {
  const c = await prisma.customer.findUniqueOrThrow({ where: { id: cust.id } });
  await updateCustomer(admin, c.id, { name: c.name, mobile: c.mobile, email: c.email, type: c.type, defaultTier: c.defaultTier, creditLimit: c.creditLimit.toString(), smsOptOut }, meta);
};

beforeAll(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  cust = await createCustomer(admin, { name: "Rahim Store", mobile: MOBILE, email: EMAIL, type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "100000" }, meta);
  emailOn();
  await queue("logged", "SMS"); await queue("sent", "EMAIL"); await queue("failed", "SMS"); await queue("failedMail", "EMAIL");
  bad.add(ids.failed).add(ids.failedMail);
  let now = Date.now() + 1000;
  for (let i = 0; i < 5; i++) { await runRound(drivers, new Date(now)); now += 60 * 60_000; }
  await queue("queued", "SMS");
});

describe("delivery log", () => {
  it("newest first, with masked recipients; a log-only SMS is never shown as sent", async () => {
    const { rows, total } = await listMessages(admin, base);
    expect(total).toBe(5);
    expect(rows[0].id).toBe(ids.queued);
    const by = (k: keyof typeof ids) => rows.find((r) => r.id === ids[k])!;
    expect(by("logged")).toMatchObject({ statusLabel: LOG_ONLY_LABEL, recipient: "017••••5678", attempts: 1 });
    expect(by("sent")).toMatchObject({ statusLabel: "Sent", recipient: "r•••@test.invalid" });
    expect(by("failed")).toMatchObject({ status: "FAILED", attempts: 5, error: "Gateway refused" });
    expect(by("queued")).toMatchObject({ status: "QUEUED", attempts: 0, error: null });
  });

  it("filters: status (sent and logged apart), channel, event and date; an unknown value is ignored", async () => {
    const list = async (f: object) => (await listMessages(admin, { ...logFilters.parse(f), ...base })).rows.map((r) => r.id).sort();
    expect(await list({ status: "LOGGED" })).toEqual([ids.logged]);
    expect(await list({ status: "SENT" })).toEqual([ids.sent]);
    expect(await list({ status: "FAILED" })).toEqual([ids.failed, ids.failedMail].sort());
    expect(await list({ channel: "EMAIL" })).toEqual([ids.sent, ids.failedMail].sort());
    expect(await list({ event: "LOW_STOCK" })).toEqual([]);
    expect(await list({ from: TODAY, to: TODAY })).toHaveLength(5);
    expect(await list({ to: addDaysISO(TODAY, -1) })).toEqual([]);
    expect(await list({ status: "NONSENSE" })).toHaveLength(5);
  });

  it("the detail shows the text; the full recipient and the provider reference never leave the server", async () => {
    const m = await getMessage(admin, ids.sent);
    expect(m.body).toContain("Rahim Store");
    expect(m.subject).toBe("Payment received: MR-sent");
    const viewer = await userWithCustomRole("LOGVIEW", [["messaging", "VIEW"]]);
    for (const r of [await call(listGet, "/api/v1/messaging/messages", viewer), await call(messageGet, `/api/v1/messaging/messages/${ids.sent}`, viewer, { params: { id: ids.sent } }),
      await call(messageGet, `/api/v1/messaging/messages/${ids.logged}`, viewer, { params: { id: ids.logged } })]) {
      expect(r.status).toBe(200);
      expect(r.text).not.toContain(MOBILE);
      expect(r.text).not.toContain(EMAIL);
      expect(r.text).not.toContain("mail-server");
    }
    expect((await call(messageGet, "/api/v1/messaging/messages/nope", viewer, { params: { id: "nope" } })).status).toBe(404);
  });

  it("CSV follows the filters, is masked and without text, and is audited", async () => {
    const viewer = await userWithCustomRole("LOGCSV", [["messaging", "VIEW"]]);
    const r = await call(exportGet, "/api/v1/messaging/messages/export?status=FAILED", viewer);
    expect(r.status).toBe(200);
    expect(r.text.trim().split("\r\n")).toHaveLength(3);
    expect(r.text).toContain("Gateway refused");
    for (const s of [MOBILE, EMAIL, "Rahim Store", "500.00"]) expect(r.text).not.toContain(s);
    const a = await prisma.auditLog.findFirstOrThrow({ where: { action: "EXPORT", entity: "MessageLog" } });
    expect(a).toMatchObject({ userId: viewer.user.id, after: { format: "CSV", filters: { status: "FAILED" }, rowCount: 2 } });
  });
});

describe("retry (OD-21)", () => {
  it("only FAILED messages, only with messaging:CREATE, never self-service", async () => {
    const viewer = await userWithCustomRole("NORETRY", [["messaging", "VIEW"]]);
    expect((await call(retryPost, `/api/v1/messaging/messages/${ids.failed}/retry`, viewer, { method: "POST", params: { id: ids.failed } })).status).toBe(403);
    for (const k of ["logged", "sent", "queued"] as const) expect(await fail(retryMessage(admin, ids[k], meta))).toMatch(/Only a failed message/);
    expect(await fail(retryMessage(admin, "nope", meta))).toMatch(/not found/i);
    const rep = await createRep(admin, { name: "Kamal", type: "SR", mobile: "01911000001" }, meta);
    const self = { ...admin, selfServiceRepId: rep.id } as AuthContext;
    expect(await fail(retryMessage(self, ids.failed, meta))).toMatch(/self-service/);
    expect(await fail(listMessages(self, base))).toMatch(/self-service/);
  });

  it("refused when the customer has opted out since, or e-mail is not configured", async () => {
    await setOptOut(true);
    expect(await fail(retryMessage(admin, ids.failed, meta))).toMatch(/opted out/);
    await setOptOut(false);
    delete process.env.SMTP_HOST;
    expect(await fail(retryMessage(admin, ids.failedMail, meta))).toMatch(/not configured/);
    expect(await prisma.messageLog.count({ where: { status: "FAILED" } })).toBe(2);
  });

  it("the same row goes back to the queue once, attempts kept, audited without recipient or text; then it is delivered", async () => {
    const sm = await userWithRole("SALES_MANAGER");
    const path = `/api/v1/messaging/messages/${ids.failed}/retry`;
    const two = await Promise.all([1, 2].map(() => call(retryPost, path, sm, { method: "POST", params: { id: ids.failed } })));
    expect(two.map((r) => r.status).sort()).toEqual([200, 422]);
    expect(await prisma.messageLog.findUniqueOrThrow({ where: { id: ids.failed } })).toMatchObject({ status: "QUEUED", attempts: 5, attemptLimit: 10 });
    const audits = await prisma.auditLog.findMany({ where: { action: "RETRY", entityId: ids.failed } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ userId: sm.user.id, after: { status: "QUEUED", attempts: 5, attemptLimit: 10 } });
    expect(JSON.stringify(audits[0])).not.toMatch(/01712345678|Rahim/);
    bad.clear();
    await runRound(drivers, new Date(Date.now() + 1000));
    expect(await prisma.messageLog.findUniqueOrThrow({ where: { id: ids.failed } })).toMatchObject({ status: "SENT", attempts: 6 });
    expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
  });
});

describe("reminder batch detail", () => {
  it("shows the filters, each message's state with a masked recipient, and the skipped customers by name", async () => {
    const tea = await makeSellable({ name: "Tea", wholesale: "100", retail: "110" });
    await receiveStock(tea.id, "50", "80", addDaysISO(TODAY, -60));
    const quiet = await createCustomer(admin, { name: "Quiet Store", mobile: "01812000003", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "100000", smsOptOut: true }, meta);
    for (const c of [cust.id, quiet.id]) {
      const s = await createSale(admin, { date: addDaysISO(TODAY, -30), customerId: c, channel: "WHOLESALE", items: [{ productId: tea.id, qty: "2" }] }, meta);
      await postSale(admin, s.id, {}, meta);
    }
    const r = await queueReminders(admin, { channels: ["SMS"], minDue: "100" }, meta);
    const b = await getBatch(admin, r.id);
    expect(b).toMatchObject({ batchNo: r.batchNo, queuedCount: 1, skippedCount: 1, filters: { area: null, rep: null, overdueDays: 7, minDue: "100" } });
    expect(b.messages).toMatchObject([{ customer: { name: "Rahim Store" }, recipient: "017••••5678", status: "QUEUED" }]);
    expect(b.skipped).toMatchObject([{ customer: { name: "Quiet Store" }, channel: "SMS", reason: "opted out" }]);
    expect((await listMessages(admin, { ...base, batchId: r.id })).total).toBe(1);

    const noCust = await userWithCustomRole("BATCHNOCUST", [["messaging", "VIEW"], ["messaging", "CREATE"]]);
    expect((await call(batchGet, `/api/v1/messaging/reminders/${r.id}`, noCust, { params: { id: r.id } })).status).toBe(403);
    expect(await fail(getBatch(admin, "nope"))).toMatch(/not found/i);
  });
});
