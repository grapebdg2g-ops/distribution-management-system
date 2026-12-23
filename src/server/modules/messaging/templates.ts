import "server-only";
import { z } from "zod";
import { prisma, withTx } from "../../db";
import { AppError, notFound } from "../../errors";
import { audit } from "../../audit";
import type { AuthContext } from "../../auth/session";
import { parseInput } from "../../validate";
import { EVENT_LABELS, MAX_EMAIL_BODY, MAX_SMS_BODY, MAX_SUBJECT, MESSAGE_EVENTS, templateProblems, type MessageEventName } from "@/lib/messaging";

/**
 * Message templates (docs/PHASE5_STEP7_PLAN.md §5): one per event and channel, seeded by migration 20261222000200.
 * Listed with messaging:VIEW; subject, text and on / off changed with messaging:EDIT, placeholders checked, audited
 * with the text before and after. The database refuses any other change (message_templates_guard).
 */

type Meta = { ip?: string | null; requestId?: string | null };

const templateInput = z.object({
  subject: z.string().trim().max(MAX_SUBJECT, `At most ${MAX_SUBJECT} characters`).optional().nullable(),
  body: z.string().trim().min(1, "Enter the message text"),
  isActive: z.boolean(),
});

export async function listTemplates() {
  const rows = await prisma.messageTemplate.findMany({ include: { updatedBy: { select: { fullName: true } } } });
  const order = (e: string) => MESSAGE_EVENTS.indexOf(e as MessageEventName);
  return rows
    .sort((a, b) => order(a.event) - order(b.event) || a.channel.localeCompare(b.channel))
    .map((t) => ({ id: t.id, event: t.event, eventLabel: EVENT_LABELS[t.event], channel: t.channel, subject: t.subject, body: t.body, isActive: t.isActive, updatedAt: t.updatedAt, updatedBy: t.updatedBy?.fullName ?? null }));
}

export async function updateTemplate(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(templateInput, raw);
  return withTx(async (tx) => {
    const before = await tx.messageTemplate.findUnique({ where: { id } });
    if (!before) throw notFound("Template");
    const fieldErrors: Record<string, string[]> = {};
    const max = before.channel === "SMS" ? MAX_SMS_BODY : MAX_EMAIL_BODY;
    const bodyProblems = templateProblems(before.event, v.body);
    if (v.body.length > max) bodyProblems.push(`At most ${max} characters`);
    if (bodyProblems.length) fieldErrors.body = bodyProblems;
    let subject: string | null = null;
    if (before.channel === "EMAIL") {
      subject = v.subject?.trim() ?? "";
      const p = subject ? templateProblems(before.event, subject) : ["Enter the e-mail subject"];
      if (p.length) fieldErrors.subject = p;
    }
    if (Object.keys(fieldErrors).length) throw new AppError("VALIDATION_ERROR", Object.values(fieldErrors)[0][0], { fieldErrors });
    const after = await tx.messageTemplate.update({ where: { id }, data: { subject, body: v.body, isActive: v.isActive, updatedById: actor.user.id } });
    await audit(tx, {
      userId: actor.user.id, action: "UPDATE", entity: "MessageTemplate", entityId: id,
      before: { event: before.event, channel: before.channel, subject: before.subject, body: before.body, isActive: before.isActive },
      after: { event: after.event, channel: after.channel, subject: after.subject, body: after.body, isActive: after.isActive }, ...meta,
    });
    return { id, event: after.event, channel: after.channel, subject: after.subject, body: after.body, isActive: after.isActive };
  });
}
