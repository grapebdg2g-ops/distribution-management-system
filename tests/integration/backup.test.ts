import { beforeAll, describe, expect, it } from "vitest";
import { rm } from "node:fs/promises";
import { prisma } from "@/server/db";
import { backupDir, createBackup, isBackupName, listBackups } from "@/server/modules/settings/backup";
import { freshDb, meta, superAdmin } from "../helpers";

beforeAll(async () => {
  await freshDb();
  await rm(backupDir(), { recursive: true, force: true });
});

describe("database backup", () => {
  it("lists nothing when no backup exists", async () => {
    expect(await listBackups()).toEqual([]);
  });

  it("creates a pg_dump archive, lists it with size and time, and audits it", async () => {
    const sa = await superAdmin();
    const b = await createBackup(sa.auth, meta);
    expect(isBackupName(b.name)).toBe(true);
    expect(b.sizeBytes).toBeGreaterThan(1000);

    const list = await listBackups();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: b.name, sizeBytes: b.sizeBytes });
    expect(Number.isNaN(Date.parse(list[0].createdAt))).toBe(false);

    const log = await prisma.auditLog.findFirst({ where: { action: "BACKUP", entityId: b.name } });
    expect(log?.userId).toBe(sa.user.id);
  });

  it("only accepts generated backup file names (no path tricks)", () => {
    expect(isBackupName("dms-20261215-071121.dump")).toBe(true);
    expect(isBackupName("../.env")).toBe(false);
    expect(isBackupName("dms-20261215-071121.dump/../../x")).toBe(false);
  });
});
