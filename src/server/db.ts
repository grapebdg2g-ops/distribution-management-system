import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, Prisma } from "@/generated/prisma/client";
import { LEGACY_OMIT } from "@/lib/legacy-omit";

// S13: every query omits the legacy employee `nid` and `salary` columns (src/lib/legacy-omit.ts).

function create(url: string) {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }), omit: LEGACY_OMIT });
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

/** Run a financial operation in one ACID transaction with sane limits. */
export function withTx<T>(fn: (tx: Tx) => Promise<T>, opts: { timeout?: number } = {}): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await attestTx(tx);
    return fn(tx);
  }, {
    isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    timeout: opts.timeout ?? 15000,
    maxWait: 5000,
  });
}
