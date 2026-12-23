import "server-only";
import { Prisma } from "../db";

/**
 * "This document counted on that day": posted, or reversed only later (its reversal journal is dated after the day).
 * Without a day: posted now. `alias` is a table alias written in our own SQL, never user input.
 */
export function liveOn(alias: "s" | "p" | "pp", asOf?: string): Prisma.Sql {
  const t = Prisma.raw(alias);
  if (!asOf) return Prisma.sql`${t}."status" = 'POSTED'`;
  return Prisma.sql`(${t}."date" <= ${asOf}::date AND (${t}."status" = 'POSTED' OR (${t}."status" = 'REVERSED'
    AND EXISTS (SELECT 1 FROM "journal_entries" v WHERE v."reversalOfId" = ${t}."journalEntryId" AND v."date" > ${asOf}::date))))`;
}
