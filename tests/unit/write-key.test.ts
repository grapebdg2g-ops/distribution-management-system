import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { registerWriteKey } from "../../prisma/seed/write-key";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const KEY = "a".repeat(40), OTHER = "b".repeat(40);

/** A stand-in database that holds dms_app_key_hash() and records the DDL sent to it. */
function fakeDb(current: string | null) {
  const sent: string[] = [];
  let hash = current;
  const query = async (sql: string) => {
    sent.push(sql);
    if (sql.startsWith("SELECT")) return [{ hash }];
    hash = /'([0-9a-f]{64})'::text/.exec(sql)![1];
    return [];
  };
  return { query, sent, hash: () => hash };
}

describe("database write key registration", () => {
  it("registers a key once and stores only its SHA-256", async () => {
    const db = fakeDb(null);
    expect(await registerWriteKey(db.query, KEY, undefined)).toBe("registered");
    expect(db.hash()).toBe(sha(KEY));
    expect(db.sent.join("\n")).not.toContain(KEY);
    expect(await registerWriteKey(db.query, KEY, undefined)).toBe("unchanged");
  });

  it("refuses to replace another key unless the previous key is given", async () => {
    const db = fakeDb(sha(OTHER));
    await expect(registerWriteKey(db.query, KEY, undefined)).rejects.toThrow(/different DMS_DB_WRITE_KEY/);
    await expect(registerWriteKey(db.query, KEY, "c".repeat(40))).rejects.toThrow(/different DMS_DB_WRITE_KEY/);
    expect(db.hash()).toBe(sha(OTHER));
    expect(await registerWriteKey(db.query, KEY, OTHER)).toBe("rotated");
    expect(db.hash()).toBe(sha(KEY));
  });

  it("refuses a missing or short key", async () => {
    const db = fakeDb(null);
    await expect(registerWriteKey(db.query, "", undefined)).rejects.toThrow(/not set/);
    await expect(registerWriteKey(db.query, "short", undefined)).rejects.toThrow(/at least 32/);
    expect(db.sent).toHaveLength(0);
  });
});
