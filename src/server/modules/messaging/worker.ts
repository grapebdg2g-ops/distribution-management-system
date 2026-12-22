import "server-only";
import { prisma, withTx, type Tx } from "../../db";
import { audit } from "../../audit";
import { backoffMs, sanitiseError, type ChannelName } from "@/lib/messaging";
import { messagingSecrets } from "./config";
import type { Drivers, OutgoingMessage } from "./drivers";

/**
 * The messaging worker (docs/PHASE5_STEP7_PLAN.md §4, P5-Q17), run by `npm run worker`. Each round:
 * 1. a message left SENDING for 10 minutes (worker stopped mid-send) is queued again — or failed, if it has no
 *    attempt left; this can send one message twice, never more;
 * 2. up to 20 due messages are claimed with FOR UPDATE SKIP LOCKED, so two workers never claim the same one;
 * 3. each is sent and marked SENT, queued again after 1, 2, 4, 8, 16 minutes, or FAILED after its last attempt;
 *    one whose customer has opted out of the channel since it was queued is not sent and FAILED at once (OD-32).
 * Only final failures and the worker's start / stop are audited (OD-23); the guarded delivery log records each send.
 */

export const CLAIM_LIMIT = 20;
export const STALE_AFTER_MS = 10 * 60_000;
export const WORKER_ENTITY = "MessagingWorker";
export const MESSAGE_ENTITY = "MessageLog";
export const OPTED_OUT_ERROR = "Not sent: the customer has opted out of this channel";
const STALE_ERROR = "Worker stopped while sending; queued again";

/** A JS Date as the database's UTC timestamp(3) (columns are timestamp without time zone, in UTC). */
const utc = (d: Date) => d.toISOString();

interface Claimed extends OutgoingMessage {
  attempts: number;
  attemptLimit: number;
}

export interface RoundResult {
  reclaimed: number;
  claimed: number;
  sent: number;
  retried: number;
  failed: number;
}

async function failAudit(tx: Tx, m: { id: string; event: string; channel: string; attempts: number }, error: string) {
  await audit(tx, { userId: null, action: "MESSAGE_FAILED", entity: MESSAGE_ENTITY, entityId: m.id, after: { event: m.event, channel: m.channel, attempts: m.attempts, error } });
}

/** Step 1. */
export async function reclaimStale(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - STALE_AFTER_MS);
  return withTx(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string; event: string; channel: string; attempts: number; attemptLimit: number }[]>`
      SELECT "id", "event"::text AS "event", "channel"::text AS "channel", "attempts", "attemptLimit" FROM "sms_logs"
       WHERE "status" = 'SENDING' AND "claimedAt" < (${utc(cutoff)}::timestamptz AT TIME ZONE 'UTC')
       ORDER BY "claimedAt" LIMIT 100 FOR UPDATE SKIP LOCKED`;
    for (const r of rows) {
      if (r.attempts >= r.attemptLimit) {
        await tx.messageLog.update({ where: { id: r.id }, data: { status: "FAILED", claimedAt: null, error: "Worker stopped while sending; no attempt left" } });
        await failAudit(tx, r, "Worker stopped while sending; no attempt left");
      } else {
        await tx.messageLog.update({ where: { id: r.id }, data: { status: "QUEUED", claimedAt: null, error: STALE_ERROR, nextAttemptAt: now } });
      }
    }
    return rows.length;
  });
}

/** Step 2: claimed rows are committed as SENDING (one attempt counted) before anything is sent. */
export async function claimDue(now = new Date(), limit = CLAIM_LIMIT): Promise<Claimed[]> {
  return withTx(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string; event: string; channel: ChannelName; recipient: string; subject: string | null; body: string; attempts: number; attemptLimit: number }[]>`
      UPDATE "sms_logs" SET "status" = 'SENDING', "attempts" = "attempts" + 1, "claimedAt" = (${utc(now)}::timestamptz AT TIME ZONE 'UTC')
       WHERE "id" IN (
         SELECT "id" FROM "sms_logs"
          WHERE "status" = 'QUEUED' AND "attempts" < "attemptLimit" AND "nextAttemptAt" <= (${utc(now)}::timestamptz AT TIME ZONE 'UTC')
          ORDER BY "nextAttemptAt", "createdAt" LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      RETURNING "id", "event"::text AS "event", "channel"::text AS "channel", "recipient", "subject", "body", "attempts", "attemptLimit"`;
    return rows;
  });
}

/** Whether the message's customer has opted out of its channel by now (staff messages have no customer). */
async function optedOut(m: Claimed): Promise<boolean> {
  const row = await prisma.messageLog.findUnique({ where: { id: m.id }, select: { customer: { select: { smsOptOut: true, emailOptOut: true } } } });
  return !!(m.channel === "SMS" ? row?.customer?.smsOptOut : row?.customer?.emailOptOut);
}

async function markFailed(m: Claimed, error: string) {
  await withTx(async (tx) => {
    await tx.messageLog.update({ where: { id: m.id }, data: { status: "FAILED", error, claimedAt: null } });
    await failAudit(tx, m, error);
  });
}

/** Step 3 for one claimed message. A driver error never escapes. */
export async function deliver(drivers: Drivers, m: Claimed, now = new Date()): Promise<"sent" | "retried" | "failed"> {
  if (await optedOut(m)) {
    await markFailed(m, OPTED_OUT_ERROR);
    return "failed";
  }
  try {
    const { providerRef } = await drivers[m.channel].send(m);
    await withTx((tx) => tx.messageLog.update({ where: { id: m.id }, data: { status: "SENT", sentAt: new Date(), providerRef: providerRef.slice(0, 200), claimedAt: null } }));
    return "sent";
  } catch (e) {
    const error = sanitiseError(e, messagingSecrets());
    if (m.attempts >= m.attemptLimit) {
      await markFailed(m, error);
      return "failed";
    }
    await withTx((tx) => tx.messageLog.update({ where: { id: m.id }, data: { status: "QUEUED", error, claimedAt: null, nextAttemptAt: new Date(now.getTime() + backoffMs(m.attempts)) } }));
    return "retried";
  }
}

/** One full round. */
export async function runRound(drivers: Drivers, now = new Date(), limit = CLAIM_LIMIT): Promise<RoundResult> {
  const reclaimed = await reclaimStale(now);
  const claimed = await claimDue(now, limit);
  const out: RoundResult = { reclaimed, claimed: claimed.length, sent: 0, retried: 0, failed: 0 };
  for (const m of claimed) out[await deliver(drivers, m, now)] += 1;
  return out;
}

export async function auditWorker(action: "WORKER_START" | "WORKER_STOP", after: Record<string, unknown>) {
  await audit(prisma, { userId: null, action, entity: WORKER_ENTITY, after });
}
