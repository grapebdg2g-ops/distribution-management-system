// The database owner's connection, for migrations, the seed, key registration, db:grant and restore only (OD-42).
// It is read from .env.owner (or the environment), never from the running server's .env. Without it, DATABASE_URL is
// used: an installation from before Phase 6, where one role did everything; `npm run db:grant` then says what to do.
import { config } from "dotenv";

config({ path: [".env.owner", ".env"], quiet: true });

const nameOf = (url) => new URL(url).pathname;

export function ownerUrl() {
  const owner = process.env.DATABASE_OWNER_URL;
  const app = process.env.DATABASE_URL;
  if (owner && app && nameOf(owner) !== nameOf(app)) {
    throw new Error("DATABASE_OWNER_URL and DATABASE_URL name different databases. Both must be the same database, with two roles.");
  }
  return owner || app || "";
}
