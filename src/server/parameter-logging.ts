import "server-only";
import { Client } from "pg";
import { PARAMETER_LOG_SQL, parameterLoggingWarnings, type ParameterLogValues } from "@/lib/parameter-logging";

const TIMEOUT_MS = 5_000;

async function read(url: string): Promise<ParameterLogValues> {
  const db = new Client({ connectionString: url, connectionTimeoutMillis: TIMEOUT_MS, query_timeout: TIMEOUT_MS });
  db.on("error", () => undefined); // a connection lost meanwhile is reported as "could not be verified"
  try {
    await db.connect();
    return (await db.query(PARAMETER_LOG_SQL)).rows[0];
  } finally {
    void db.end().catch(() => undefined);
  }
}

/** The startup check of the web server and the worker (P5-Q20). It only warns: it never throws, and callers do not wait for it. */
export async function warnParameterLogging(prefix: string, url = process.env.DATABASE_URL ?? "", warn: (line: string) => void = console.warn): Promise<void> {
  const values = await read(url).catch(() => null); // the error itself is not printed: it can name the host or the user
  for (const w of parameterLoggingWarnings(values)) warn(`${prefix} WARNING: ${w}`);
}
