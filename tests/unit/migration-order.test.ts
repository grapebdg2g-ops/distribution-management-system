import { describe, expect, it } from "vitest";
import { checkMigrationOrder, readGitRef, readWorkingTree, type MigrationSet } from "../../scripts/check-migration-order";

const set = (entries: Record<string, string>): MigrationSet => new Map(Object.entries(entries));

const BASE = set({
  "20261215000000_init": "a1",
  "20261215000100_integrity": "a2",
  "20261217000400_opening_import_controls": "a3",
});

describe("migration order guard", () => {
  it("passes when a new migration sorts after the latest existing one", () => {
    const r = checkMigrationOrder(BASE, set({ ...Object.fromEntries(BASE), "20261218000000_sales_invoices": "b1" }));
    expect(r.errors).toEqual([]);
    expect(r.added).toEqual(["20261218000000_sales_invoices"]);
    expect(r.latestBase).toBe("20261217000400_opening_import_controls");
  });

  it("fails when a new migration's timestamp is earlier than the latest existing one (e.g. created with today's clock)", () => {
    const r = checkMigrationOrder(BASE, set({ ...Object.fromEntries(BASE), "20261215150000_new_change": "b1" }));
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toContain('"20261215150000_new_change" does not sort after the latest existing migration "20261217000400_opening_import_controls"');
  });

  it("fails when a new migration reuses the latest timestamp with a later-sorting suffix", () => {
    const r = checkMigrationOrder(BASE, set({ ...Object.fromEntries(BASE), "20261217000400_zz_more": "b1" }));
    expect(r.errors.join("\n")).toMatch(/share the timestamp 20261217000400/);
    expect(r.errors.join("\n")).toMatch(/does not sort after/);
  });

  it("fails when an existing migration is modified, deleted or renamed", () => {
    const head = set({
      "20261215000000_init": "CHANGED",
      "20261217000400_opening_import_controls_renamed": "a3",
      "20261218000000_next": "b1",
    });
    const errors = checkMigrationOrder(BASE, head).errors.join("\n");
    expect(errors).toContain('"20261215000000_init" was modified');
    expect(errors).toContain('"20261215000100_integrity" was deleted or renamed');
    expect(errors).toContain('"20261217000400_opening_import_controls" was deleted or renamed');
  });

  it("rejects badly formed names", () => {
    const r = checkMigrationOrder(null, set({ "2026121800_short": "x", "20261218000000-Bad-Name": "y", "20261218000100_ok_name": "z" }));
    expect(r.errors).toHaveLength(2);
  });

  it("without a base commit only checks names and duplicate timestamps", () => {
    expect(checkMigrationOrder(null, BASE).errors).toEqual([]);
    expect(checkMigrationOrder(null, set({ "20261218000000_a": "1", "20261218000000_b": "2" })).errors).toHaveLength(1);
  });

  it("the repository's own migrations pass against the committed tree", () => {
    const head = readWorkingTree();
    expect(head.size).toBeGreaterThanOrEqual(8);
    expect(checkMigrationOrder(readGitRef("HEAD"), head).errors).toEqual([]);
  });
});
