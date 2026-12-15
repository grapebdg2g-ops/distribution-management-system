import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, Prisma } from "@/generated/prisma/client";

export type Tx = Prisma.TransactionClient;
export type Db = PrismaClient | Tx;

function create(url: string) {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
}

const g = globalThis as unknown as { __dmsPrisma?: PrismaClient };

/** Singleton (survives Next.js dev hot reloads). */
export const prisma: PrismaClient = g.__dmsPrisma ?? create(process.env.DATABASE_URL ?? "");
if (process.env.NODE_ENV !== "production") g.__dmsPrisma = prisma;

export { Prisma };

/** Run a financial operation in one ACID transaction with sane limits. */
export function withTx<T>(fn: (tx: Tx) => Promise<T>, opts: { timeout?: number } = {}): Promise<T> {
  return prisma.$transaction(fn, {
    isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    timeout: opts.timeout ?? 15000,
    maxWait: 5000,
  });
}
