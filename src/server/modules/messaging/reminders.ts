import "server-only";
import { z } from "zod";
import { prisma, withTx, type Db } from "../../db";
import { AppError, forbidden, notFound } from "../../errors";
import { audit } from "../../audit";
import { can, type AuthContext } from "../../auth/session";
import { SELF_SERVICE_DENIED } from "../sr/scope";
import { getSettings } from "../settings/service";
import { customerBalances } from "../customers/service";
import { saleDues } from "../sales/dues";
import { D, dec, formatBDT, moneyStr } from "@/lib/money";
import { dbDateToISO, formatDate, todayISO } from "@/lib/dates";
import { maskRecipient, normaliseBdMobile, statusLabel, validEmail, type ChannelName } from "@/lib/messaging";
import { emailConfigured } from "./config";
import { parseInput } from "../../validate";
import { enqueueMessages, type MessageDraft } from "./outbox";

/**
 * Due reminders → customers, manual bulk (P5-Q16; docs/PHASE5_STEP7_PLAN.md §6). A user with messaging:CREATE and
 * customers:VIEW chooses customers with dues by area, SR / DSR, overdue days and minimum due, previews them and queues
 * one batch. Opted-out customers, missing addresses and customers reminded within the repeat window are skipped and
 * listed with the reason. SR / DSR self-service accounts cannot use reminders.
 *
 * Due = the customer's receivable on the AR ledger (the figure on the customer list). Overdue days count from the
 * oldest unpaid invoice, or from the opening balance date when no invoice is open.
 */

export const MAX_BATCH = 500;
type Meta = { ip?: string | null; requestId?: string | null };

/** An empty form field means "not given", never 0. */
const blank = (v: unknown) => (v === null || (typeof v === "string" && !v.trim()) ? undefined : v);
const DAYS = "Enter whole days, 0 to 3650";

export const reminderFilters = z.object({
  channels: z.array(z.enum(["SMS", "EMAIL"])).min(1, "Choose SMS, e-mail or both").max(2).transform((c) => [...new Set(c)].sort() as ChannelName[]),
  areaId: z.string().trim().max(40).optional().nullable().transform((v) => v || null),
  repId: z.string().trim().max(40).optional().nullable().transform((v) => v || null),
  overdueDays: z.preprocess(blank, z.coerce.number({ error: DAYS }).int(DAYS).min(0, DAYS).max(3650, DAYS).optional()), // blank = the setting
  minDue: z.preprocess(blank, z.string().trim().regex(/^\d+(\.\d{1,2})?$/, "Enter an amount").optional()).transform((v) => v ?? null),
});
export type ReminderFilters = z.infer<typeof reminderFilters>;

export type ReminderSkip = "opted out" | "no valid mobile" | "no e-mail address" | "e-mail not configured" | "template off" | "reminded recently";

export interface ReminderLine {
  customerId: string;
  code: string;
  name: string;
  due: string;
  oldestDueDate: string;
  overdueDays: number;
  channel: ChannelName;
  status: "send" | "skip";
  reason: ReminderSkip | null;
}

function assertAllowed(actor: AuthContext) {
  if (actor.selfServiceRepId) throw new AppError("FORBIDDEN", SELF_SERVICE_DENIED);
  if (!can(actor, "messaging", "CREATE") || !can(actor, "customers", "VIEW")) throw forbidden("Due reminders need the messaging create and customer view permissions");
}

const days = (fromISO: string, toISO: string) => Math.round((Date.parse(`${toISO}T00:00:00Z`) - Date.parse(`${fromISO}T00:00:00Z`)) / 86_400_000);

/** The lines a batch would queue now (one per customer and channel), in customer-code order. */
async function buildLines(db: Db, f: ReminderFilters, today: string) {
  const s = await getSettings(db);
  const overdueDays = f.overdueDays ?? s["notify.dueReminderDays"];
  const minDue = dec(f.minDue ?? "0");
  const customers = await db.customer.findMany({
    where: {
      status: "ACTIVE", isWalkIn: false,
      ...(f.areaId ? { areaId: f.areaId } : {}),
      ...(f.repId ? { assignments: { some: { repId: f.repId, endedAt: null } } } : {}),
    },
    select: { id: true, code: true, name: true, mobile: true, email: true, smsOptOut: true, emailOptOut: true, openingBalance: true, openingBalanceDate: true },
    orderBy: { code: "asc" },
  });
  const bal = await customerBalances(db, customers.map((c) => c.id));
  const owing = customers.filter((c) => dec(bal.get(c.id) ?? "0").gt(0) && dec(bal.get(c.id) ?? "0").gte(minDue));
  const open = await saleDues(db, { customerIds: owing.map((c) => c.id), onlyOpen: true });
  const oldest = new Map<string, string>();
  for (const d of open) {
    const iso = dbDateToISO(d.date);
    const cur = oldest.get(d.customerId);
    if (!cur || iso < cur) oldest.set(d.customerId, iso);
  }
  const repeatDays = s["messaging.reminderRepeatDays"];
  const since = new Date(Date.now() - repeatDays * 86_400_000);
  const recent = new Set(
    (await db.messageLog.findMany({
      where: { event: "DUE_REMINDER", customerId: { in: owing.map((c) => c.id) }, status: { not: "FAILED" }, createdAt: { gte: since } },
      select: { customerId: true, channel: true },
    })).map((m) => `${m.customerId}:${m.channel}`),
  );
  const templates = await db.messageTemplate.findMany({ where: { event: "DUE_REMINDER" }, select: { channel: true, isActive: true } });
  const active = new Set(templates.filter((t) => t.isActive).map((t) => t.channel));
  const mail = emailConfigured();
  const lines: ReminderLine[] = [];
  const recipients = new Map<string, string>();
  for (const c of owing) {
    const from = oldest.get(c.id) ?? (c.openingBalanceDate && dec(c.openingBalance.toString()).gt(0) ? dbDateToISO(c.openingBalanceDate) : null);
    if (!from) continue; // a balance with no unpaid invoice or dated opening balance has no overdue days
    const age = days(from, today);
    if (age < overdueDays) continue;
    for (const channel of f.channels) {
      const to = channel === "SMS" ? normaliseBdMobile(c.mobile) : validEmail(c.email);
      const reason: ReminderSkip | null =
        (channel === "SMS" ? c.smsOptOut : c.emailOptOut) ? "opted out"
        : channel === "EMAIL" && !mail ? "e-mail not configured"
        : !active.has(channel) ? "template off"
        : !to ? (channel === "SMS" ? "no valid mobile" : "no e-mail address")
        : recent.has(`${c.id}:${channel}`) ? "reminded recently"
        : null;
      if (!reason) recipients.set(`${c.id}:${channel}`, to!);
      lines.push({
        customerId: c.id, code: c.code, name: c.name, due: moneyStr(D.max(dec(bal.get(c.id) ?? "0"), 0)), oldestDueDate: from, overdueDays: age,
        channel, status: reason ? "skip" : "send", reason,
      });
    }
  }
  return { lines, recipients, overdueDays, repeatDays };
}

function summary(lines: ReminderLine[]) {
  const skipped: Record<string, number> = {};
  for (const l of lines) if (l.reason) skipped[l.reason] = (skipped[l.reason] ?? 0) + 1;
  return { send: lines.filter((l) => l.status === "send").length, skip: lines.filter((l) => l.status === "skip").length, skipped };
}

export async function previewReminders(actor: AuthContext, raw: unknown) {
  assertAllowed(actor);
  const f = parseInput(reminderFilters, raw);
  const { lines, overdueDays, repeatDays } = await buildLines(prisma, f, todayISO());
  return { filters: { ...f, overdueDays }, repeatDays, lines, ...summary(lines), limit: MAX_BATCH };
}

/** Queue one batch: the batch row, then every message, in one transaction; the counts recorded equal the messages. */
export async function queueReminders(actor: AuthContext, raw: unknown, meta: Meta) {
  assertAllowed(actor);
  const f = parseInput(reminderFilters, raw);
  return withTx(async (tx) => {
    // One batch at a time, so two users cannot remind the same customers inside the repeat window.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('dms_due_reminder_batch'))`;
    const today = todayISO();
    const { lines, recipients, overdueDays } = await buildLines(tx, f, today);
    const customers = new Set(lines.map((l) => l.customerId));
    if (customers.size > MAX_BATCH) throw new AppError("VALIDATION_ERROR", `At most ${MAX_BATCH} customers per batch; narrow the filters (this selection has ${customers.size})`);
    const toSend = lines.filter((l) => l.status === "send");
    if (!toSend.length) throw new AppError("VALIDATION_ERROR", "No customer in this selection can be reminded now");
    const [{ n }] = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('message_batch_no_seq') AS n`;
    const batchNo = `MSG-${String(n).padStart(6, "0")}`;
    const s = summary(lines);
    const batch = await tx.messageBatch.create({
      data: {
        batchNo, channels: f.channels, filters: { ...f, overdueDays }, queuedCount: s.send, skippedCount: s.skip,
        skipped: lines.filter((l) => l.reason).map((l) => ({ customerId: l.customerId, channel: l.channel, reason: l.reason })),
        createdById: actor.user.id,
      },
    });
    const company = (await tx.company.findFirst({ select: { name: true } }))?.name ?? "";
    const drafts: MessageDraft[] = toSend.map((l) => ({
      event: "DUE_REMINDER", channel: l.channel, recipient: recipients.get(`${l.customerId}:${l.channel}`),
      values: { customer_name: l.name, due: formatBDT(l.due), oldest_due_date: formatDate(l.oldestDueDate), overdue_days: String(l.overdueDays), company },
      dedupKey: `DUE_REMINDER:${batch.id}:${l.customerId}:${l.channel}`, entity: "MessageBatch", entityId: batch.id,
      customerId: l.customerId, batchId: batch.id, createdById: actor.user.id,
    }));
    const r = await enqueueMessages(tx, drafts);
    if (r.queued !== drafts.length) throw new AppError("CONFLICT", "The reminders could not all be queued; nothing was queued. Try again.");
    await audit(tx, { userId: actor.user.id, action: "QUEUE", entity: "MessageBatch", entityId: batch.id, after: { batchNo, channels: f.channels, queued: s.send, skipped: s.skip, skippedByReason: s.skipped } /* counts only (§6) */, ...meta });
    return { id: batch.id, batchNo, queued: s.send, skipped: s.skip, lines };
  });
}

export async function listBatches(actor: AuthContext, q: { page: number; pageSize: number }) {
  assertAllowed(actor);
  const [rows, total] = await Promise.all([
    prisma.messageBatch.findMany({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
      select: { id: true, batchNo: true, channels: true, queuedCount: true, skippedCount: true, createdAt: true, createdBy: { select: { fullName: true } } },
    }),
    prisma.messageBatch.count(),
  ]);
  return { rows, total };
}

/** One batch: its filters, the state of its messages now, and the customers it skipped with the reason. */
export async function getBatch(actor: AuthContext, id: string) {
  assertAllowed(actor);
  const b = await prisma.messageBatch.findUnique({ where: { id }, include: { createdBy: { select: { fullName: true } } } });
  if (!b) throw notFound("Reminder batch");
  const f = b.filters as { areaId?: string | null; repId?: string | null; overdueDays?: number; minDue?: string | null };
  const skipped = b.skipped as { customerId: string; channel: ChannelName; reason: string }[];
  const [area, rep, customers, messages] = await Promise.all([
    f.areaId ? prisma.area.findUnique({ where: { id: f.areaId }, select: { name: true } }) : null,
    f.repId ? prisma.salesRepresentative.findUnique({ where: { id: f.repId }, select: { code: true, employee: { select: { name: true } } } }) : null,
    prisma.customer.findMany({ where: { id: { in: skipped.map((s) => s.customerId) } }, select: { id: true, code: true, name: true } }),
    prisma.messageLog.findMany({
      where: { batchId: id }, orderBy: [{ customer: { code: "asc" } }, { channel: "asc" }],
      select: { id: true, channel: true, recipient: true, status: true, providerRef: true, customer: { select: { id: true, code: true, name: true } } },
    }),
  ]);
  const byId = new Map(customers.map((c) => [c.id, c]));
  return {
    id: b.id, batchNo: b.batchNo, channels: b.channels, queuedCount: b.queuedCount, skippedCount: b.skippedCount, createdAt: b.createdAt, createdBy: b.createdBy.fullName,
    filters: { area: area?.name ?? null, rep: rep ? `${rep.employee.name} (${rep.code})` : null, overdueDays: f.overdueDays ?? 0, minDue: f.minDue ?? null },
    messages: messages.map((m) => ({
      id: m.id, customer: m.customer, channel: m.channel as ChannelName, recipient: maskRecipient(m.channel, m.recipient),
      status: m.status, statusLabel: statusLabel(m.channel, m.status, m.providerRef),
    })),
    skipped: skipped.map((s) => ({ customer: byId.get(s.customerId) ?? null, channel: s.channel, reason: s.reason })),
  };
}
