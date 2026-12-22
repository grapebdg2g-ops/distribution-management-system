import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, Prisma } from "@/generated/prisma/client";
import { LEGACY_OMIT } from "@/lib/legacy-omit";

// S13: every query omits the legacy employee `nid` and `salary` columns (src/lib/legacy-omit.ts).

// Timestamps are stored in UTC (docs/DATABASE.md). Triggers stamp some of them with the database's clock, which follows the
// session's time zone, so every connection uses UTC whatever the server's own setting is.
function create(url: string) {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url, options: "-c TimeZone=UTC" }), omit: LEGACY_OMIT });
}

type DmsPrismaClient = ReturnType<typeof create>;
export type Tx = Omit<DmsPrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;
export type Db = DmsPrismaClient | Tx;

const g = globalThis as unknown as { __dmsPrisma?: DmsPrismaClient };

/** Singleton (survives Next.js dev hot reloads). */
export const prisma: DmsPrismaClient = g.__dmsPrisma ?? create(process.env.DATABASE_URL ?? "");
if (process.env.NODE_ENV !== "production") g.__dmsPrisma = prisma;

export { Prisma };

/**
 * Mark a transaction as the application's (migration 20261219001100): the database accepts approval
 * requests and audit entries only from a transaction carrying DMS_DB_WRITE_KEY. The key is sent as a
 * bound parameter and holds for this transaction only. Without the key nothing is written (fail closed).
 */
export async function attestTx(tx: Tx) {
  const key = process.env.DMS_DB_WRITE_KEY;
  if (!key) throw new Error("DMS_DB_WRITE_KEY is not configured: the database refuses approval and audit writes without it (see .env.example)");
  await tx.$queryRaw`SELECT set_config('dms.write_key', ${key}, true)`;
}

/** PostgreSQL ended the transaction because of another one: deadlock (40P01) or serialization failure (40001). Nothing was saved. */
export function isLockConflict(err: unknown): boolean {
  const e = err as { code?: string; message?: string; meta?: { code?: string } } | null;
  return e?.code === "P2034" || e?.meta?.code === "40P01" || e?.meta?.code === "40001" || /\b(?:40P01|40001)\b|deadlock detected/.test(e?.message ?? "");
}

const MAX_ATTEMPTS = 4;

/**
 * Run a financial operation in one ACID transaction with sane limits. A transaction that PostgreSQL ended because of a lock
 * conflict was rolled back whole, so it is run again (docs/PHASE1_PLAN.md, docs/DATABASE.md). `fn` may therefore run more
 * than once: it must change nothing outside the transaction (no e-mail, no file).
 */
export async function withTx<T>(fn: (tx: Tx) => Promise<T>, opts: { timeout?: number } = {}): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        await attestTx(tx);
        return fn(tx);
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        timeout: opts.timeout ?? 15000,
        maxWait: 5000,
      });
    } catch (e) {
      if (attempt >= MAX_ATTEMPTS || !isLockConflict(e)) throw e;
      await new Promise((resolve) => setTimeout(resolve, 20 * attempt + Math.random() * 80));
    }
  }
}
