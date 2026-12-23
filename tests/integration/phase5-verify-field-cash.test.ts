/**
 * Phase 5 Step 9a (docs/PHASE5_STEP9_PLAN.md §3, §4): the db:verify checks of field cash, assignments and opt-outs pass
 * on real workflows and name the document on damaged data; the parameter-logging warning; UTC connections.
 * Damage is written with the guards switched off, as only the tables' owner can, and undone after each case.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { ownerDb } from "../owner-db";
import { createRep } from "@/server/modules/sr/service";
import { setCustomerRep } from "@/server/modules/sr/assignments";
import { createCustomer, updateCustomer } from "@/server/modules/customers/service";
import { createCollection } from "@/server/modules/sales/collections";
import { createSale, postSale } from "@/server/modules/sales/service";
import { cancelFieldCollection, createFieldCollection, postFieldCollection, reverseFieldCollection } from "@/server/modules/sr/field-collections";
import { createDeposit, reverseDeposit } from "@/server/modules/sr/deposits";
import { requestAdjustment, reverseAdjustment } from "@/server/modules/sr/adjustments";
import { decide } from "@/server/modules/approvals/decide";
import { updateSettings } from "@/server/modules/settings/service";
import { postJournal } from "@/server/posting/journal";
import { warnParameterLogging } from "@/server/parameter-logging";
import { enqueueMessages } from "@/server/modules/messaging/outbox";
import { runRound } from "@/server/modules/messaging/worker";
import { logSmsDriver } from "@/server/modules/messaging/drivers";
import { runChecks, runWarnings } from "../../scripts/verify-ledgers";
import { fundAccount, freshDb, makeSellable, meta, receiveStock, superAdmin, TODAY, userWithRole } from "../helpers";
import type { AuthContext } from "@/server/auth/session";

const url = process.env.DATABASE_URL!;
const V = {
  balance: "SR Receivable (1250) per SR / DSR", field: "Field collections: a posted one", deposit: "SR / DSR deposits: one matching",
  reversal: "Field collection and deposit reversals", adjust: "Every posted write-off / commission offset", assign: "Customer assignments: one SR / DSR",
  message: "No message was sent to a customer", guard: "Field cash and assignments are protected",
};

let admin: AuthContext;
let kamal: { id: string };
let nasir: { id: string };
let rahim: { id: string };
let invoice: { id: string };
const id: Record<string, string> = {};
const no: Record<string, string> = {};

let undo: string[] = [];
/** Runs `sql` with the user triggers of `table` off; `back` restores the row after the test. */
async function damage(table: string, sql: string, back: string) {
  const run = (q: string) => ownerDb.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
    await tx.$executeRawUnsafe(q);
    await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
  });
  await run(sql);
  undo.push(`${table}\n${back}`);
}
const problems = async (name: string) => {
  const r = (await runChecks(url)).find((x) => x.name.startsWith(name))!;
  return r.problems.join("\n");
};

afterEach(async () => {
  for (const u of undo.reverse()) {
    const [table, back] = u.split("\n");
    await ownerDb.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
      await tx.$executeRawUnsafe(back);
      await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
    });
  }
  undo = [];
});

beforeAll(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  const cash = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cash, "10000");
  const soap = await makeSellable({ name: "Soap", wholesale: "90", retail: "100" });
  await receiveStock(soap.id, "500", "80");
  kamal = await createRep(admin, { name: "Kamal", type: "SR", mobile: "01911000001" }, meta);
  nasir = await createRep(admin, { name: "Nasir", type: "SR", mobile: "01911000002" }, meta);
  rahim = await createCustomer(admin, { name: "Rahim Store", mobile: "01811000001", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "1000000" }, meta);
  await setCustomerRep(admin, rahim.id, { repId: kamal.id, reason: "Route 1" }, meta);
  const [entry, poster, checker] = [(await userWithRole("ACCOUNTANT")).auth, (await userWithRole("ACCOUNTANT")).auth, (await userWithRole("ACCOUNTANT")).auth];
  invoice = await createSale(admin, { date: TODAY, customerId: rahim.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "40" }] }, meta);
  await postSale(admin, invoice.id, {}, meta);
  await updateSettings(admin, { "posting.journalApprovalThreshold": "100" }, meta);

  const enter = (amount: string) => createFieldCollection(entry, { date: TODAY, customerId: rahim.id, amount }, meta);
  const collect = async (amount: string) => { const f = await enter(amount); await postFieldCollection(poster, f.id, meta); return f.id; };
  id.fc = await collect("1000");
  id.fcDirect = await collect("60"); // at or below the limit: reversed directly by another user
  await reverseFieldCollection(checker, id.fcDirect, { reason: "Entered twice" }, meta);
  id.fcAsked = await collect("300"); // above it: request, approved by the original poster (O1)
  const ask = await reverseFieldCollection(checker, id.fcAsked, { reason: "Wrong shop" }, meta) as { approvalId?: string };
  const approvalOf = async (entityId: string) => (await prisma.approvalRequest.findFirstOrThrow({ where: { entityId, status: "PENDING" } })).id;
  await decide(poster, ask.approvalId ?? await approvalOf(id.fcAsked), "APPROVED", null, meta);
  id.office = (await createCollection(admin, { date: TODAY, customerId: rahim.id, moneyAccountId: cash, amount: "15" }, meta)).id;
  id.fcPending = (await enter("20")).id;
  id.fcCancelled = (await enter("30")).id;
  await cancelFieldCollection(entry, id.fcCancelled, { reason: "Not paid" }, meta);

  const deposit = async (amount: string) => (await createDeposit(poster, { date: TODAY, repId: kamal.id, moneyAccountId: cash, amount }, meta)).id;
  id.dep = await deposit("400");
  id.depReversed = await deposit("50");
  await reverseDeposit(checker, id.depReversed, { reason: "Wrong account" }, meta);
  await withTx((tx) => postJournal(tx, {
    date: TODAY, source: "COMMISSION", narration: "test commission", userId: admin.user.id,
    lines: [{ account: { key: "COMMISSION_EXPENSE" }, debit: "90", salesRepId: kamal.id }, { account: { key: "COMMISSION_PAYABLE" }, credit: "90", salesRepId: kamal.id }],
  }));
  const adjust = async (kind: "writeOff" | "offset", amount: string) => {
    const r = await requestAdjustment(entry, kind, { date: TODAY, repId: kamal.id, amount, reason: "Shortage on route" }, meta);
    await decide(checker, r.approvalId, "APPROVED", null, meta);
    return r.id;
  };
  id.wo = await adjust("writeOff", "70");
  id.off = await adjust("offset", "40");
  id.woReversed = await adjust("writeOff", "25");
  await reverseAdjustment(poster, "writeOff", id.woReversed, { reason: "Cash was found" }, meta);
  // Raising and lowering the limit later must not turn valid reversals into failures.
  await updateSettings(admin, { "posting.journalApprovalThreshold": "10" }, meta);
  for (const [k, v] of Object.entries(id)) {
    if (k === "office") continue;
    no[k] = k.startsWith("fc") ? (await prisma.fieldCollection.findUniqueOrThrow({ where: { id: v } })).entryNo
      : k.startsWith("dep") ? (await prisma.srDeposit.findUniqueOrThrow({ where: { id: v } })).depositNo
        : k.startsWith("wo") ? (await prisma.srWriteOff.findUniqueOrThrow({ where: { id: v } })).writeOffNo : (await prisma.commissionOffset.findUniqueOrThrow({ where: { id: v } })).offsetNo;
  }
});

describe("db:verify on field cash and assignments", () => {
  it("passes on every path: collected, reversed directly and by request, cancelled, deposited, written off, offset", async () => {
    expect((await runChecks(url)).filter((r) => !r.ok && !r.name.startsWith("Commission Payable (2300)"))).toEqual([]); // the commission above is a bare journal
  });

  it("V1: names the SR / DSR whose 1250 balance is not its documents'", async () => {
    await damage("sr_deposits", `UPDATE "sr_deposits" SET "amount" = 399 WHERE "id" = '${id.dep}'`, `UPDATE "sr_deposits" SET "amount" = 400 WHERE "id" = '${id.dep}'`);
    expect(await problems(V.balance)).toMatch(/^SR\S*: ledger 490\.00, documents 491\.00$/);
    expect(await problems(V.deposit)).toContain(`${no.dep} for 399.00: its journal does not match`); // V3
  });

  it("V2: a collection posted by its enterer, of another SR / DSR, or with another receipt", async () => {
    const f = await prisma.fieldCollection.findUniqueOrThrow({ where: { id: id.fc } });
    const set = (sql: string, back: string, row = id.fc) => damage("field_collections", `UPDATE "field_collections" SET ${sql} WHERE "id" = '${row}'`, `UPDATE "field_collections" SET ${back} WHERE "id" = '${row}'`);
    await set(`"postedById" = "createdById"`, `"postedById" = '${f.postedById}'`);
    expect(await problems(V.field)).toBe(`${no.fc}: not posted by a second user`);
    await set(`"postedById" = '${f.postedById}', "entryRepId" = '${nasir.id}'`, `"entryRepId" = '${kamal.id}'`);
    expect(await problems(V.field)).toContain(`${no.fc}: its receipt differs`);
    expect(await problems(V.assign)).toContain(`${no.fc}: its SR / DSR was not the customer's`); // V6
    await set(`"entryRepId" = '${kamal.id}', "paymentId" = '${id.office}'`, `"paymentId" = '${f.paymentId}'`);
    expect(await problems(V.field)).toMatch(new RegExp(`${no.fc}: its receipt differs[\\s\\S]*: a receipt without a money account that is no field collection`));
    // Even with the triggers off, constraints refuse a posting without a receipt and a cancellation without a reason.
    await expect(set(`"paymentId" = NULL`, `"note" = NULL`)).rejects.toThrow(/fc_state/);
    await expect(set(`"cancelReason" = ' '`, `"note" = NULL`, id.fcCancelled)).rejects.toThrow(/fc_state/);
  });

  it("V2: a receipt whose journal credits another customer", async () => {
    const f = await prisma.fieldCollection.findUniqueOrThrow({ where: { id: id.fc }, include: { payment: true } });
    const other = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
    const line = `"journalEntryId" = '${f.payment!.journalEntryId}' AND "credit" > 0`;
    await damage("journal_entry_lines", `UPDATE "journal_entry_lines" SET "customerId" = '${other.id}' WHERE ${line}`, `UPDATE "journal_entry_lines" SET "customerId" = '${rahim.id}' WHERE ${line}`);
    expect(await problems(V.field)).toBe(`${no.fc}: its journal is not Dr SR Receivable (its rep) / Cr AR (its customer) for its amount`);
  });

  it("V4: a direct reversal by the poster, above the limit, or with another document's approval", async () => {
    const d = await prisma.srDeposit.findUniqueOrThrow({ where: { id: id.depReversed } });
    const dep = (sql: string, back: string) => damage("sr_deposits", `UPDATE "sr_deposits" SET ${sql} WHERE "id" = '${d.id}'`, `UPDATE "sr_deposits" SET ${back} WHERE "id" = '${d.id}'`);
    await dep(`"reversedById" = "createdById"`, `"reversedById" = '${d.reversedById}'`);
    expect(await problems(V.reversal)).toBe(`${no.depReversed} for 50.00: reversed directly by the user who posted it`);
    await expect(dep(`"reversalReason" = ''`, `"note" = NULL`)).rejects.toThrow(/srd_reversal_link/);
    await dep(`"reversedById" = '${d.reversedById}'`, `"note" = NULL`);

    const f = await prisma.fieldCollection.findUniqueOrThrow({ where: { id: id.fcAsked } });
    const wo = await prisma.srWriteOff.findUniqueOrThrow({ where: { id: id.wo } });
    const fc = (sql: string) => damage("field_collections", `UPDATE "field_collections" SET ${sql} WHERE "id" = '${f.id}'`, `UPDATE "field_collections" SET "reversalApprovalId" = '${f.reversalApprovalId}' WHERE "id" = '${f.id}'`);
    await fc(`"reversalApprovalId" = NULL`);
    expect(await problems(V.reversal)).toBe(`${no.fcAsked} for 300.00: reversed above the limit without an approval request`);
    await fc(`"reversalApprovalId" = '${wo.approvalId}'`);
    expect(await problems(V.reversal)).toBe(`${no.fcAsked} for 300.00: the reversal entry names another approval`);
  });

  it("V4: a journal reversed behind the document's back", async () => {
    const { journalEntryId: je } = await prisma.srDeposit.findUniqueOrThrow({ where: { id: id.dep } });
    await damage("journal_entries", `UPDATE "journal_entries" SET "status" = 'REVERSED' WHERE "id" = '${je}'`, `UPDATE "journal_entries" SET "status" = 'POSTED' WHERE "id" = '${je}'`);
    expect(await problems(V.reversal)).toBe(`${no.dep} for 400.00: its journal is reversed, the document is not`);
  });

  it("V5: a write-off or offset without its own approval, or with another amount", async () => {
    const wo = await prisma.srWriteOff.findUniqueOrThrow({ where: { id: id.wo } });
    const offset = await prisma.commissionOffset.findUniqueOrThrow({ where: { id: id.off } });
    await damage("sr_write_offs", `UPDATE "sr_write_offs" SET "approvalId" = '${offset.approvalId}' WHERE "id" = '${id.wo}'`, `UPDATE "sr_write_offs" SET "approvalId" = '${wo.approvalId}' WHERE "id" = '${id.wo}'`);
    await damage("commission_offsets", `UPDATE "commission_offsets" SET "amount" = 41 WHERE "id" = '${id.off}'`, `UPDATE "commission_offsets" SET "amount" = 40 WHERE "id" = '${id.off}'`);
    const p = await problems(V.adjust);
    expect(p).toContain(`${no.wo} for 70.00: it has no approved request`);
    expect(p).toContain(`${no.off} for 41.00: its journal does not match`);
  });

  it("V6: an invoice with the wrong or no SR / DSR; two at once; the Walk-in Customer assigned", async () => {
    const inv = await prisma.sale.findUniqueOrThrow({ where: { id: invoice.id } });
    // The assignment is moved an hour back, so the invoice is clearly inside it (one minute of tolerance).
    const a = await prisma.customerRepAssignment.findFirstOrThrow({ where: { customerId: rahim.id } });
    await damage("customer_rep_assignments", `UPDATE "customer_rep_assignments" SET "startedAt" = "startedAt" - interval '1 hour' WHERE "id" = '${a.id}'`, `UPDATE "customer_rep_assignments" SET "startedAt" = "startedAt" + interval '1 hour' WHERE "id" = '${a.id}'`);
    expect(await problems(V.assign)).toBe("");
    for (const rep of [`'${nasir.id}'`, "NULL"]) {
      await damage("sales", `UPDATE "sales" SET "salesRepId" = ${rep} WHERE "id" = '${inv.id}'`, `UPDATE "sales" SET "salesRepId" = '${kamal.id}' WHERE "id" = '${inv.id}'`);
      expect(await problems(V.assign)).toBe(`${inv.invoiceNo}: its SR / DSR was not the customer's when it was posted`);
    }
    await damage("sales", `UPDATE "sales" SET "salesRepId" = '${kamal.id}' WHERE "id" = '${inv.id}'`, `UPDATE "sales" SET "salesRepId" = '${kamal.id}' WHERE "id" = '${inv.id}'`);
    const walkIn = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
    const add = (rowId: string, cust: string) => `INSERT INTO "customer_rep_assignments" ("id", "customerId", "repId", "startedAt", "startedById", "startReason", "endedAt", "endedById", "endReason") VALUES ('${rowId}', '${cust}', '${nasir.id}', now() - interval '30 minutes', '${admin.user.id}', 'test', now(), '${admin.user.id}', 'test')`;
    await damage("customer_rep_assignments", add("bad-1", rahim.id), `DELETE FROM "customer_rep_assignments" WHERE "id" = 'bad-1'`);
    await damage("customer_rep_assignments", add("bad-2", walkIn.id), `DELETE FROM "customer_rep_assignments" WHERE "id" = 'bad-2'`);
    const p = await problems(V.assign);
    expect(p).toMatch(/customer \S+: two SR \/ DSRs at the same time/);
    expect(p).toContain("the Walk-in Customer has an SR / DSR");
  });

  it("V7: a message sent after the opt-out, and a stored secret (named by id only)", async () => {
    await withTx((tx) => enqueueMessages(tx, [{
      event: "PAYMENT_RECEIVED", channel: "SMS", recipient: "01811000001", customerId: rahim.id, dedupKey: "PAYMENT_RECEIVED:verify-1",
      values: { customer_name: "Rahim", receipt_no: "MR-1", amount: "1", date: "15-12-2026", due: "0", company: "Test" },
    }]));
    const quiet = { send: logSmsDriver(() => undefined).send };
    await runRound({ SMS: quiet, EMAIL: quiet });
    const m = await prisma.messageLog.findUniqueOrThrow({ where: { dedupKey: "PAYMENT_RECEIVED:verify-1" } });
    expect(m.status).toBe("SENT");
    const c = await prisma.customer.findUniqueOrThrow({ where: { id: rahim.id } });
    await updateCustomer(admin, c.id, { name: c.name, mobile: c.mobile, type: c.type, defaultTier: c.defaultTier, creditLimit: c.creditLimit.toString(), smsOptOut: true }, meta);
    expect(await problems(V.message)).toBe(""); // sent before the opt-out
    await damage("sms_logs", `UPDATE "sms_logs" SET "sentAt" = "sentAt" + interval '10 minutes' WHERE "id" = '${m.id}'`, `UPDATE "sms_logs" SET "sentAt" = "sentAt" - interval '10 minutes' WHERE "id" = '${m.id}'`);
    expect(await problems(V.message)).toBe(`message ${m.id} was sent after the customer opted out`);
    await damage("sms_logs", `UPDATE "sms_logs" SET "channel" = 'EMAIL', "subject" = 'x' WHERE "id" = '${m.id}'`, `UPDATE "sms_logs" SET "channel" = 'SMS', "subject" = NULL WHERE "id" = '${m.id}'`);
    expect(await problems(V.message)).toBe(""); // the opt-out is per channel

    const secret = process.env.DMS_DB_WRITE_KEY!;
    await damage("sms_logs", `UPDATE "sms_logs" SET "body" = 'key ${secret}' WHERE "id" = '${m.id}'`, `UPDATE "sms_logs" SET "body" = 'restored' WHERE "id" = '${m.id}'`);
    const p = await problems(V.message);
    expect(p).toBe(`message ${m.id} holds a configured secret`);
    expect(p).not.toContain(secret);
  });

  it("V8: a guard switched off", async () => {
    await ownerDb.$executeRawUnsafe(`ALTER TABLE "field_collections" DISABLE TRIGGER "field_collections_guard"`);
    const p = await problems(V.guard);
    await ownerDb.$executeRawUnsafe(`ALTER TABLE "field_collections" ENABLE TRIGGER "field_collections_guard"`);
    expect(p).toBe("trigger field_collections_guard on field_collections is missing or disabled");
  });

  it.each(["field_collections", "sr_deposits", "sr_write_offs", "commission_offsets", "sr_adjustment_reversals", "customer_rep_assignments"])(
    "OD-35: TRUNCATE %s is refused, and V8 notices when that protection is off", async (table) => {
      await expect(ownerDb.$executeRawUnsafe(`TRUNCATE "${table}" CASCADE`)).rejects.toThrow(new RegExp(`DMS_IMMUTABLE: ${table} cannot be truncated`));
      await ownerDb.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "dms_no_truncate"`);
      const p = await problems(V.guard);
      await ownerDb.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "dms_no_truncate"`);
      expect(p).toBe(`trigger dms_no_truncate on ${table} is missing or disabled`);
    },
  );
});

describe("parameter-logging warning (P5-Q20)", () => {
  const withOption = (name: string, v: string) => { const u = new URL(url); u.searchParams.set("options", `-c ${name}=${v}`); return u.toString(); };

  it("reads the server's setting; the same text at startup and in db:verify", async () => {
    const bad = withOption("log_parameter_max_length_on_error", "64");
    const lines: string[] = [];
    await warnParameterLogging("[server]", bad, (l) => lines.push(l));
    expect(lines.filter((l) => l.includes("log_parameter_max_length_on_error is 64B, expected 0"))).toHaveLength(1);
    expect((await runWarnings(bad)).map((w) => `[server] WARNING: ${w}`)).toEqual(lines);
    expect((await runWarnings(url)).some((w) => w.includes("on_error"))).toBe(false);
  });

  it("an unreachable database is reported as not verified, without its address, user or password", async () => {
    const lines: string[] = [];
    await warnParameterLogging("[worker]", "postgresql://someuser:somepass@127.0.0.1:1/nowhere", (l) => lines.push(l));
    expect(lines).toHaveLength(2);
    for (const l of lines) {
      expect(l).toContain("could not be verified");
      expect(l).not.toMatch(/someuser|somepass|127\.0\.0\.1|nowhere/);
    }
  });
});

describe("timestamps are stored in UTC whatever the server's time zone", () => {
  it("a database set to Asia/Dhaka still stamps UTC through the application", async () => {
    const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    await ownerDb.$executeRawUnsafe(`ALTER DATABASE "${db}" SET timezone = 'Asia/Dhaka'`);
    try {
      await prisma.$disconnect(); // new connections take the database's setting
      const [r] = await prisma.$queryRaw<{ tz: string; at: Date }[]>`SELECT current_setting('TimeZone') AS tz, clock_timestamp()::timestamp AS at`;
      expect(r.tz).toBe("UTC");
      expect(Math.abs(r.at.getTime() - Date.now())).toBeLessThan(60_000);
    } finally {
      await ownerDb.$executeRawUnsafe(`ALTER DATABASE "${db}" RESET timezone`);
      await prisma.$disconnect();
    }
  });
});
