import "server-only";
import type { Db } from "../db";
import { AppError } from "../errors";

/**
 * Fixed-window counter stored in Postgres (survives restarts; single atomic upsert).
 * Returns the count in the current window after incrementing.
 */
export async function hit(db: Db, key: string, windowSeconds: number): Promise<number> {
  const rows = await db.$queryRaw<{ count: number }[]>`
    INSERT INTO "rate_limits" ("key", "windowStart", "count")
    VALUES (${key}, now(), 1)
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "rate_limits"."windowStart" < now() - make_interval(secs => ${windowSeconds})
                     THEN 1 ELSE "rate_limits"."count" + 1 END,
      "windowStart" = CASE WHEN "rate_limits"."windowStart" < now() - make_interval(secs => ${windowSeconds})
                     THEN now() ELSE "rate_limits"."windowStart" END
    RETURNING "count"`;
  return Number(rows[0].count);
}

export async function enforce(db: Db, key: string, limit: number, windowSeconds: number, message = "Too many attempts. Please wait and try again.") {
  const n = await hit(db, key, windowSeconds);
  if (n > limit) throw new AppError("RATE_LIMITED", message, { retryAfterSeconds: windowSeconds });
}

export async function reset(db: Db, key: string) {
  await db.rateLimit.deleteMany({ where: { key } });
}
