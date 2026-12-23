/**
 * Messaging worker (P5-Q17): `npm run worker`, a separate process next to `npm start`.
 * It uses the server's DATABASE_URL and DMS_DB_WRITE_KEY (the database takes message updates and audit rows only
 * from attested transactions) and sends queued messages: SMS through the log-only driver (nothing leaves the
 * machine), e-mail through SMTP when SMTP_HOST is set. Stopping it only delays messages; postings never wait for it.
 */
import "dotenv/config";
import { defaultDrivers } from "@/server/modules/messaging/drivers";
import { messagingStatus } from "@/server/modules/messaging/config";
import { auditWorker, runRound } from "@/server/modules/messaging/worker";
import { prisma } from "@/server/db";
import { warnParameterLogging } from "@/server/parameter-logging";

const POLL_MS = 5_000;

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  if (!process.env.DMS_DB_WRITE_KEY) throw new Error("DMS_DB_WRITE_KEY is not set: the worker uses the server's write key (see .env.example)");
  const drivers = defaultDrivers(); // refuses SMS_DRIVER other than "log" and invalid SMTP settings
  const status = messagingStatus();
  await auditWorker("WORKER_START", { pid: process.pid, ...status });
  console.log(`[worker] started: SMS ${status.sms}, e-mail ${status.email}; polling every ${POLL_MS / 1000} s`);

  void warnParameterLogging("[worker]"); // P5-Q20; never delays the start

  let stopping = false;
  let wake: (() => void) | null = null;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[worker] ${signal}: finishing the current round, then stopping`);
    wake?.();
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));

  while (!stopping) {
    try {
      const r = await runRound(drivers);
      if (r.claimed || r.reclaimed) console.log(`[worker] claimed ${r.claimed}: sent ${r.sent}, retry ${r.retried}, failed ${r.failed}; reclaimed ${r.reclaimed}`);
      if (r.claimed > 0) continue; // more may be waiting
    } catch (e) {
      // The database may be unreachable: report the kind of error only, then wait for the next round.
      console.error(`[worker] round failed: ${e instanceof Error ? e.name : "error"}`);
    }
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, POLL_MS);
      wake = () => { clearTimeout(t); resolve(); };
    });
    wake = null;
  }
  await auditWorker("WORKER_STOP", { pid: process.pid }).catch(() => undefined);
  await prisma.$disconnect();
  console.log("[worker] stopped");
}

main().catch(async (e) => {
  console.error(`[worker] not started: ${e instanceof Error ? e.message : "unknown error"}`);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
