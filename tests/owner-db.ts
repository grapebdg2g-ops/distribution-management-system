import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { LEGACY_OMIT } from "@/lib/legacy-omit";
import { attestTx, type Tx } from "@/server/db";

/**
 * The owner of the test database. Only for what the application's role cannot do: wiping, switching a guard off to
 * prepare damaged data, and proving that a guard also refuses a role whose rights would allow the statement.
 */
export const ownerDb = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_OWNER_URL ?? "", options: "-c TimeZone=UTC" }), omit: LEGACY_OMIT });

/** withTx with the owner's rights: the transaction carries the application's write key. */
export const ownerTx = <T>(fn: (tx: Tx) => Promise<T>) => ownerDb.$transaction(async (tx) => { await attestTx(tx); return fn(tx); }, { timeout: 15000 });
