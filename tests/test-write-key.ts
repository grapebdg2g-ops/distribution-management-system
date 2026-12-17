import { createHash } from "node:crypto";

/**
 * The database write key used by the test run (prisma/seed/write-key.ts). A configured
 * DMS_DB_WRITE_KEY wins; otherwise a key for the test database only is derived from its URL, so no
 * key is stored in the repository.
 */
export function testWriteKey(url = process.env.TEST_DATABASE_URL ?? ""): string {
  if (process.env.DMS_DB_WRITE_KEY) return process.env.DMS_DB_WRITE_KEY;
  return `test-only-${createHash("sha256").update(`dms-test-write-key:${url}`).digest("hex")}`;
}
