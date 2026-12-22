import "server-only";
import type { Tx } from "../db";
import { AppError, rule } from "../errors";
import { audit } from "../audit";
import { can, type AuthContext } from "../auth/session";
import { getSettings } from "../modules/settings/service";
import { D, dec, moneyStr, type Dec } from "@/lib/money";
import { formatDate } from "@/lib/dates";

/**
 * Cash / bank overdraw control (setting `payments.overdrawPolicy`).
 *
 * A money account's balance is derived from its ledger account (Dr − Cr). Paying out X on date d lowers
 * the balance on d and on every later day by X, so the check is on the LOWEST end-of-day balance from d
 * onwards: a back-dated payment must not push an earlier day negative even if today's balance is fine.
 *
 *   BLOCK              never allowed
 *   APPROVER_OVERRIDE  allowed only for a user with accounting:APPROVE who gives a reason (audited)
 *   ALLOW              no check
 *
 * Call inside the posting transaction, before the journal is written. The money account rows are
 * locked (id order) so two concurrent payments cannot both pass the check. NO KEY: a receipt that only refers to the
 * account (foreign key) does not wait, otherwise a payment and a receipt could wait for each other.
 */
export type Outflow = { moneyAccountId: string; amount: Dec };
export type OverdrawOverride = { reason?: string | null } | null | undefined;

export const OVERRIDE_PERMISSION = ["accounting", "APPROVE"] as const;

/** Lowest end-of-day balance of a ledger account on `dateISO` and every later date with postings. */
export async function lowestBalanceFrom(tx: Tx, coaId: string, dateISO: string): Promise<Dec> {
  const rows = await tx.$queryRaw<{ low: string }[]>`
    WITH opening AS (
      SELECT COALESCE(SUM("debit" - "credit"), 0) AS bal FROM "journal_entry_lines" WHERE "accountId" = ${coaId} AND "date" <= ${dateISO}::date
    ), later AS (
      SELECT "date", SUM("debit" - "credit") AS net FROM "journal_entry_lines" WHERE "accountId" = ${coaId} AND "date" > ${dateISO}::date GROUP BY "date"
    ), running AS (
      SELECT (SELECT bal FROM opening) + SUM(net) OVER (ORDER BY "date") AS bal FROM later
    )
    SELECT LEAST((SELECT bal FROM opening), COALESCE((SELECT MIN(bal) FROM running), (SELECT bal FROM opening)))::text AS low`;
  return dec(rows[0].low);
}

export async function assertFundsAvailable(
  tx: Tx, actor: AuthContext, args: { date: string; outflows: Outflow[]; document: string; entity: string; entityId: string; override?: OverdrawOverride; meta?: { ip?: string | null; requestId?: string | null } },
) {
  const policy = (await getSettings(tx))["payments.overdrawPolicy"];
  if (policy === "ALLOW") return;

  const byAccount = new Map<string, Dec>();
  for (const o of args.outflows) if (o.amount.gt(0)) byAccount.set(o.moneyAccountId, (byAccount.get(o.moneyAccountId) ?? new D(0)).plus(o.amount));
  if (!byAccount.size) return;

  const ids = [...byAccount.keys()].sort();
  await tx.$queryRaw`SELECT "id" FROM "accounts" WHERE "id" = ANY(${ids}::text[]) ORDER BY "id" FOR NO KEY UPDATE`;
  const accounts = await tx.moneyAccount.findMany({ where: { id: { in: ids } } });

  const short: { moneyAccountId: string; name: string; available: string; required: string }[] = [];
  for (const acc of accounts) {
    const need = byAccount.get(acc.id)!;
    const low = await lowestBalanceFrom(tx, acc.coaId, args.date);
    if (low.minus(need).lt(0)) short.push({ moneyAccountId: acc.id, name: acc.name, available: moneyStr(D.max(low, 0)), required: moneyStr(need) });
  }
  if (!short.length) return;

  const canOverride = policy === "APPROVER_OVERRIDE" && can(actor, ...OVERRIDE_PERMISSION);
  const reason = args.override?.reason?.trim();
  if (canOverride && reason) {
    await audit(tx, {
      userId: actor.user.id, action: "OVERDRAW_OVERRIDE", entity: args.entity, entityId: args.entityId,
      after: { document: args.document, date: args.date, reason, accounts: short }, ...(args.meta ?? {}),
    });
    return;
  }
  if (reason && !canOverride) {
    throw new AppError("FORBIDDEN", policy === "BLOCK"
      ? "Overdrawing a cash or bank account is switched off in Settings"
      : "Only a user who can approve accounting entries may allow an account to go below zero");
  }
  const s = short[0];
  throw rule(
    `Not enough money in ${s.name}: ${s.required} needed, ${s.available} available on ${formatDate(args.date)}${short.length > 1 ? ` (and ${short.length - 1} more account)` : ""}.`
      + (canOverride ? " You can allow it with a reason." : ""),
    { code: "INSUFFICIENT_FUNDS", accounts: short, canOverride },
  );
}
