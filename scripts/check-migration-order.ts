/**
 * Migration-order guard.  Run: npm run db:check-migrations [-- <base-git-ref>]
 *
 * Prisma applies migrations in the lexicographic order of their folder names and never looks at
 * the clock. A new migration whose name sorts BEFORE one that already exists would therefore run
 * in a different order on a fresh database than on an upgraded one, and can break a fresh install
 * (see DEVELOPMENT.md, "Migration naming rule").
 *
 * Compared with the base commit (the target branch of a pull request, or the previous commit of a
 * push), this script fails when:
 *   1. a migration folder name is not `<14-digit timestamp>_<snake_case_name>`;
 *   2. two migrations share the same timestamp;
 *   3. an existing migration was deleted or renamed;
 *   4. an existing migration's migration.sql was changed;
 *   5. a newly added migration does not sort after the latest existing migration.
 * Without a base commit (first push of a branch, manual run) only rules 1 and 2 are checked.
 *
 * The base ref comes from the first argument, else MIGRATION_BASE_REF, else origin/main.
 * The current state is read from the working tree, so an uncommitted new migration is checked too.
 * Exit codes: 0 = pass, 1 = rule broken, 2 = could not run (e.g. base ref not available).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const MIGRATIONS_DIR = "prisma/migrations";
export const MIGRATION_NAME = /^(\d{14})_[a-z0-9]+(?:_[a-z0-9]+)*$/;

/** migration folder name → git blob hash of its migration.sql */
export type MigrationSet = Map<string, string>;

export type OrderReport = { errors: string[]; added: string[]; latestBase: string | null };

const timestampOf = (name: string) => MIGRATION_NAME.exec(name)?.[1] ?? null;

/** Pure rule check: `base` is null when there is no base commit to compare with. */
export function checkMigrationOrder(base: MigrationSet | null, head: MigrationSet): OrderReport {
  const errors: string[] = [];
  const headNames = [...head.keys()].sort();

  const seen = new Map<string, string>();
  for (const name of headNames) {
    const ts = timestampOf(name);
    if (!ts) {
      errors.push(`"${name}" is not a valid migration name: use <YYYYMMDDHHMMSS>_<snake_case_description>.`);
      continue;
    }
    const other = seen.get(ts);
    if (other) errors.push(`"${name}" and "${other}" share the timestamp ${ts}; every migration needs its own.`);
    else seen.set(ts, name);
  }

  if (!base) return { errors, added: [], latestBase: null };

  const baseNames = [...base.keys()].sort();
  const latestBase = baseNames.at(-1) ?? null;
  for (const name of baseNames) {
    if (!head.has(name)) {
      errors.push(`Existing migration "${name}" was deleted or renamed. Applied migrations must never be removed or renamed.`);
    } else if (head.get(name) !== base.get(name)) {
      errors.push(`Existing migration "${name}" was modified. Applied migrations must never change; add a new migration instead.`);
    }
  }

  const added = headNames.filter((n) => !base.has(n));
  if (latestBase) {
    const latestTs = timestampOf(latestBase) ?? latestBase;
    for (const name of added) {
      const ts = timestampOf(name);
      if (ts && ts <= latestTs) {
        errors.push(
          `New migration "${name}" does not sort after the latest existing migration "${latestBase}". ` +
            `Rename the new folder so its timestamp is later than ${latestTs}.`,
        );
      }
    }
  }
  return { errors, added, latestBase };
}

const git = (args: string[]) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** Migrations as they are in the working tree. */
export function readWorkingTree(root = process.cwd()): MigrationSet {
  const dir = path.join(root, MIGRATIONS_DIR);
  const set: MigrationSet = new Map();
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (!statSync(full).isDirectory()) continue;
    const sql = path.join(full, "migration.sql");
    set.set(name, existsSync(sql) ? git(["hash-object", sql]).trim() : "(missing migration.sql)");
  }
  return set;
}

/** Migrations as they are at a git commit. */
export function readGitRef(ref: string): MigrationSet {
  const set: MigrationSet = new Map();
  for (const line of git(["ls-tree", "-r", ref, "--", `${MIGRATIONS_DIR}/`]).split("\n")) {
    const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
    if (!m) continue;
    const parts = m[2].split("/");
    if (parts.length === 4 && parts[3] === "migration.sql") set.set(parts[2], m[1]);
  }
  return set;
}

function main() {
  const ref = (process.argv[2] ?? process.env.MIGRATION_BASE_REF ?? "origin/main").trim();
  const noBase = ref === "" || /^0+$/.test(ref);
  let base: MigrationSet | null = null;
  if (!noBase) {
    try {
      git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    } catch {
      console.error(`Base ref "${ref}" is not available. Fetch it first (CI: actions/checkout with fetch-depth: 0).`);
      process.exit(2);
    }
    base = readGitRef(ref);
  }
  const head = readWorkingTree();
  const report = checkMigrationOrder(base, head);

  console.log(base ? `Compared with ${ref}: ${base.size} existing migration(s), latest ${report.latestBase ?? "(none)"}.`
    : "No base commit to compare with: checking names and timestamps only.");
  if (report.added.length) console.log(`New migration(s): ${report.added.join(", ")}`);
  if (report.errors.length) {
    for (const e of report.errors) console.error(`FAIL  ${e}`);
    process.exit(1);
  }
  console.log(`PASS  ${head.size} migration(s) in order; existing migrations unchanged.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
