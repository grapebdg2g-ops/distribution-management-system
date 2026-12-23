/**
 * The application's database write key (migration 20261219001100_phase4_approval_audit_integrity).
 *
 * The application sets the key, DMS_DB_WRITE_KEY, at the start of every transaction; the database
 * accepts approval requests and audit entries only from a transaction that carries it. The database
 * stores only the key's SHA-256, in the function dms_app_key_hash(). This records it:
 *   - nothing registered yet          → register the key;
 *   - the same key already registered → nothing to do;
 *   - another key registered          → replaced only when DMS_DB_WRITE_KEY_PREVIOUS is that key
 *                                        (rotation); otherwise refused, so a wrong key in .env cannot
 *                                        silently take over.
 */
import { createHash } from "node:crypto";

export const MIN_WRITE_KEY_LENGTH = 32;

export type RawQuery = (sql: string) => Promise<unknown[]>;

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

export function checkWriteKey(key: string | undefined, name = "DMS_DB_WRITE_KEY"): string {
  if (!key) throw new Error(`${name} is not set. Generate one with: openssl rand -hex 32`);
  if (key.length < MIN_WRITE_KEY_LENGTH) throw new Error(`${name} must be at least ${MIN_WRITE_KEY_LENGTH} characters (openssl rand -hex 32)`);
  return key;
}

export async function registerWriteKey(
  query: RawQuery,
  key: string | undefined = process.env.DMS_DB_WRITE_KEY,
  previous: string | undefined = process.env.DMS_DB_WRITE_KEY_PREVIOUS,
): Promise<"registered" | "unchanged" | "rotated"> {
  const hash = sha256(checkWriteKey(key));
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("Unexpected key hash");
  const rows = (await query(`SELECT dms_app_key_hash() AS "hash"`)) as { hash: string | null }[];
  const current = rows[0]?.hash ?? null;
  if (current === hash) return "unchanged";
  if (current !== null && !(previous && sha256(previous) === current)) {
    throw new Error("A different DMS_DB_WRITE_KEY is registered in this database. To rotate it, set DMS_DB_WRITE_KEY_PREVIOUS to the key in use and run `npm run db:register-write-key` again.");
  }
  await query(`CREATE OR REPLACE FUNCTION dms_app_key_hash() RETURNS TEXT AS $$ SELECT '${hash}'::text $$ LANGUAGE sql STABLE SET search_path = public, pg_temp`);
  return current === null ? "registered" : "rotated";
}
