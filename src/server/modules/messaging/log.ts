import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma, withTx } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { can, type AuthContext } from "../../auth/session";
import { range } from "../audit/queries";
import { SELF_SERVICE_DENIED } from "../sr/scope";
import { EVENT_LABELS, LOG_ONLY_REF, maskRecipient, MESSAGE_EVENTS, statusLabel, type ChannelName } from "@/lib/messaging";
import { formatDateTime } from "@/lib/dates";
import { emailConfigured } from "./config";
import { MESSAGE_ENTITY } from "./worker";

/**
 * Delivery log (docs/PHASE5_STEP7_PLAN.md §7): every queued message with its state, read with messaging:VIEW. The
 * recipient leaves the server only masked, in lists, details and the CSV. A FAILED message can be put back in the
 * queue with messaging:CREATE (OD-21).
 */

type Meta = { ip?: string | null; requestId?: string | null };
/** The database allows exactly this many more attempts per re-queue (sms_logs_guard). */
const RETRY_ATTEMPTS = 5;
export const MAX_EXPORT = 10_000;

/** LOGGED = an SMS recorded by the log-only driver (OD-20); SENT = really handed to a provider. */
export const LOG_STATUSES = ["QUEUED", "SENDING", "SENT", "LOGGED", "FAILED"] as const;

/** An unknown value in the address bar is ignored rather than failing the page. */
export const logFilters = z.object({
  event: z.enum(MESSAGE_EVENTS).optional().catch(undefined),
  channel: z.enum(["SMS", "EMAIL"]).optional().catch(undefined),
  status: z.enum(LOG_STATUSES).optional().catch(undefined),
  batchId: z.string().max(40).optional().catch(undefined),
  from: z.string().max(10).optional().catch(undefined),
  to: z.string().max(10).optional().catch(undefined),
});
export type LogFilters = z.infer<typeof logFilters>;

function assertView(actor: AuthContext) {
  if (actor.selfServiceRepId) throw new AppError("FORBIDDEN", SELF_SERVICE_DENIED);
  if (!can(actor, "messaging", "VIEW")) throw forbidden();
}

function where(f: LogFilters): Prisma.MessageLogWhereInput {
  const created = range(f.from, f.to);
  return {
    ...(f.event ? { event: f.event } : {}),
    ...(f.channel ? { channel: f.channel } : {}),
    ...(f.batchId ? { batchId: f.batchId } : {}),
    ...(created ? { createdAt: created } : {}),
    ...(f.status === "LOGGED" ? { status: "SENT", providerRef: LOG_ONLY_REF }
      : f.status === "SENT" ? { status: "SENT", NOT: { providerRef: LOG_ONLY_REF } }
      : f.status ? { status: f.status } : {}),
  };
}

const LIST = {
  id: true, createdAt: true, event: true, channel: true, recipient: true, status: true, providerRef: true, attempts: true, attemptLimit: true,
  error: true, sentAt: true, nextAttemptAt: true, batchId: true, batch: { select: { batchNo: true } },
} satisfies Prisma.MessageLogSelect;

function view(m: Prisma.MessageLogGetPayload<{ select: typeof LIST }>) {
  const channel = m.channel as ChannelName;
  return {
    id: m.id, createdAt: m.createdAt, event: m.event, eventLabel: EVENT_LABELS[m.event], channel, recipient: maskRecipient(channel, m.recipient),
    status: m.status, statusLabel: statusLabel(channel, m.status, m.providerRef), attempts: m.attempts, attemptLimit: m.attemptLimit, error: m.error,
    sentAt: m.sentAt, nextAttemptAt: m.status === "QUEUED" ? m.nextAttemptAt : null, batchId: m.batchId, batchNo: m.batch?.batchNo ?? null,
  };
}

const NEWEST = [{ createdAt: "desc" }, { id: "desc" }] satisfies Prisma.MessageLogOrderByWithRelationInput[];

export async function listMessages(actor: AuthContext, q: LogFilters & { page: number; pageSize: number }) {
  assertView(actor);
  const w = where(q);
  const [rows, total] = await Promise.all([
    prisma.messageLog.findMany({ where: w, select: LIST, orderBy: NEWEST, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.messageLog.count({ where: w }),
  ]);
  return { rows: rows.map(view), total };
}

/** The filtered log for the reports menu; the caller has checked messaging:VIEW. Refused above `max` rows, never cut. */
export async function messagesForReport(f: LogFilters, max: number) {
  const rows = await prisma.messageLog.findMany({ where: where(f), select: LIST, orderBy: NEWEST, take: max + 1 });
  return { rows: rows.slice(0, max).map(view), tooMany: rows.length > max };
}

/** One message with its text. The provider's reference is not shown: it may name the mail server. */
export async function getMessage(actor: AuthContext, id: string) {
  assertView(actor);
  const m = await prisma.messageLog.findUnique({ where: { id }, select: { ...LIST, subject: true, body: true } });
  if (!m) throw notFound("Message");
  return { ...view(m), subject: m.subject, body: m.body };
}

/** CSV of the filtered log: no message text, recipients masked, audited EXPORT. */
export async function exportMessages(actor: AuthContext, f: LogFilters, meta: Meta) {
  assertView(actor);
  const w = where(f);
  const count = await prisma.messageLog.count({ where: w });
  if (count > MAX_EXPORT) throw new AppError("VALIDATION_ERROR", `At most ${MAX_EXPORT} messages per file; narrow the filters (this selection has ${count})`);
  const rows = (await prisma.messageLog.findMany({ where: w, select: LIST, orderBy: NEWEST })).map(view);
  const filters = Object.fromEntries(Object.entries({ event: f.event, channel: f.channel, status: f.status, batchId: f.batchId, from: f.from, to: f.to }).filter(([, v]) => v));
  await audit(prisma, { userId: actor.user.id, action: "EXPORT", entity: MESSAGE_ENTITY, entityId: "delivery-log", after: { format: "CSV", filters, rowCount: rows.length }, ...meta });
  return [
    ["Queued at", "Event", "Channel", "Recipient", "Batch", "Status", "Attempts", "Sent / logged at", "Last error"],
    ...rows.map((r) => [formatDateTime(r.createdAt), r.eventLabel, r.channel === "SMS" ? "SMS" : "E-mail", r.recipient, r.batchNo, r.statusLabel, r.attempts, formatDateTime(r.sentAt), r.error]),
  ];
}

/**
 * Puts a FAILED message back in the queue (OD-21): the same row, its attempts kept, five more allowed. Refused when
 * the customer has opted out since, or when e-mail is no longer configured (it could only fail again).
 */
export async function retryMessage(actor: AuthContext, id: string, meta: Meta) {
  if (actor.selfServiceRepId) throw new AppError("FORBIDDEN", SELF_SERVICE_DENIED);
  if (!can(actor, "messaging", "CREATE")) throw forbidden();
  return withTx(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "sms_logs" WHERE "id" = ${id} FOR UPDATE`;
    const m = await tx.messageLog.findUnique({ where: { id }, include: { customer: { select: { smsOptOut: true, emailOptOut: true } } } });
    if (!m) throw notFound("Message");
    if (m.status !== "FAILED") throw rule("Only a failed message can be queued again");
    if (m.channel === "SMS" ? m.customer?.smsOptOut : m.customer?.emailOptOut) throw rule("The customer has opted out of this channel, so the message is not queued again");
    if (m.channel === "EMAIL" && !emailConfigured()) throw rule("E-mail is not configured on the server, so the message is not queued again");
    const attemptLimit = m.attempts + RETRY_ATTEMPTS;
    await tx.messageLog.update({ where: { id }, data: { status: "QUEUED", attemptLimit, nextAttemptAt: new Date() } });
    await audit(tx, {
      userId: actor.user.id, action: "RETRY", entity: MESSAGE_ENTITY, entityId: id,
      before: { status: "FAILED", attemptLimit: m.attemptLimit }, after: { status: "QUEUED", event: m.event, channel: m.channel, attempts: m.attempts, attemptLimit }, ...meta,
    });
    return { id, status: "QUEUED" as const, attempts: m.attempts, attemptLimit };
  });
}
