// Prints libpq connection variables (NUL-separated KEY=VALUE) parsed from DATABASE_URL,
// or with --owner from the owner's connection (scripts/owner-env.mjs).
// Used by backup.sh / restore.sh so the password travels in the environment, never on a command line.
import { ownerUrl } from "./owner-env.mjs";

const raw = process.argv[2] === "--owner" ? ownerUrl() : process.argv[2] || process.env.DATABASE_URL;
if (!raw) {
  console.error("DATABASE_URL is not set (put it in .env or the environment).");
  process.exit(1);
}
const url = new URL(raw);
const vars = {
  PGHOST: url.hostname,
  PGPORT: url.port || "5432",
  PGUSER: decodeURIComponent(url.username),
  PGPASSWORD: decodeURIComponent(url.password),
  PGDATABASE: decodeURIComponent(url.pathname.replace(/^\//, "")),
};
const ssl = url.searchParams.get("sslmode");
if (ssl) vars.PGSSLMODE = ssl;
process.stdout.write(Object.entries(vars).map(([k, v]) => `${k}=${v}\0`).join(""));
