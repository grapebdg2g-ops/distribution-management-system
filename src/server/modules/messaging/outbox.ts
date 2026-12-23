import "server-only";
import type { Tx } from "../../db";
import {
  normaliseBdMobile, renderTemplate, sanitiseError, validEmail,
  type ChannelName, type MessageEventName,
} from "@/lib/messaging";
import { emailConfigured, messagingSecrets } from "./config";

/**
 * The outbox (docs/PHASE5_STEP7_PLAN.md §4, P5-Q17). A business transaction queues its messages here; the worker
 * sends them later. Queuing never makes the business transaction fail: everything runs inside a savepoint, and a
 * message that cannot be queued is reported as skipped, never thrown.
 */

export interface MessageDraft {
  event: MessageEventName;
  channel: ChannelName;
  /** Mobile (SMS) or e-mail address as held on the customer or user; normalised and checked here. */
  recipient: string | null | undefined;
  /** Placeholder values (already formatted for display). */
  values: Record<string, string>;
  /** Unique per message: "<EVENT>:<document or batch>:<recipient id>:<channel>". */
  dedupKey: string;
  entity?: string;
  entityId?: string;
  customerId?: string;
  userId?: string;
  batchId?: string;
  createdById?: string | null;
}

export type SkipReason = "template off" | "e-mail not configured" | "no valid mobile" | "no e-mail address" | "already queued" | "could not queue";

export interface EnqueueResult {
  queued: number;
  skipped: { dedupKey: string; reason: SkipReason }[];
}

/** Queue messages inside the caller's (attested) transaction. Never throws because of messaging. */
export async function enqueueMessages(tx: Tx, drafts: MessageDraft[]): Promise<EnqueueResult> {
  const result: EnqueueResult = { queued: 0, skipped: [] };
  if (!drafts.length) return result;
  await tx.$executeRaw`SAVEPOINT dms_messaging`;
  try {
    const events = [...new Set(drafts.map((d) => d.event))];
    const templates = await tx.messageTemplate.findMany({ where: { event: { in: events } } });
    const tpl = new Map(templates.map((t) => [`${t.event}:${t.channel}`, t]));
    const email = emailConfigured();
    const now = new Date();
    const rows = [];
    for (const d of drafts) {
      const t = tpl.get(`${d.event}:${d.channel}`);
      if (!t || !t.isActive) { result.skipped.push({ dedupKey: d.dedupKey, reason: "template off" }); continue; }
      if (d.channel === "EMAIL" && !email) { result.skipped.push({ dedupKey: d.dedupKey, reason: "e-mail not configured" }); continue; }
      const recipient = d.channel === "SMS" ? normaliseBdMobile(d.recipient) : validEmail(d.recipient);
      if (!recipient) { result.skipped.push({ dedupKey: d.dedupKey, reason: d.channel === "SMS" ? "no valid mobile" : "no e-mail address" }); continue; }
      rows.push({
        event: d.event,
        channel: d.channel,
        recipient,
        subject: d.channel === "EMAIL" ? renderTemplate(t.subject ?? "", d.values).slice(0, 200) : null,
        body: renderTemplate(t.body, d.values).slice(0, 4000),
        templateCode: d.event,
        entity: d.entity ?? null,
        entityId: d.entityId ?? null,
        dedupKey: d.dedupKey,
        customerId: d.customerId ?? null,
        userId: d.userId ?? null,
        batchId: d.batchId ?? null,
        createdById: d.createdById ?? null,
        nextAttemptAt: now,
      });
    }
    if (rows.length) {
      const existing = new Set(
        (await tx.messageLog.findMany({ where: { dedupKey: { in: rows.map((r) => r.dedupKey) } }, select: { dedupKey: true } })).map((r) => r.dedupKey),
      );
      const fresh = rows.filter((r) => !existing.has(r.dedupKey));
      for (const r of rows) if (existing.has(r.dedupKey)) result.skipped.push({ dedupKey: r.dedupKey, reason: "already queued" });
      if (fresh.length) {
        // A concurrent transaction may queue the same key first: those rows are skipped by the unique key.
        const inserted = new Set((await tx.messageLog.createManyAndReturn({ data: fresh, skipDuplicates: true, select: { dedupKey: true } })).map((r) => r.dedupKey));
        result.queued = inserted.size;
        for (const r of fresh) if (!inserted.has(r.dedupKey)) result.skipped.push({ dedupKey: r.dedupKey, reason: "already queued" });
      }
    }
    await tx.$executeRaw`RELEASE SAVEPOINT dms_messaging`;
    return result;
  } catch (e) {
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT dms_messaging`;
    await tx.$executeRaw`RELEASE SAVEPOINT dms_messaging`;
    console.error(`[messaging] could not queue ${drafts.length} message(s): ${sanitiseError(e, messagingSecrets())}`);
    return { queued: 0, skipped: drafts.map((d) => ({ dedupKey: d.dedupKey, reason: "could not queue" as const })) };
  }
}
