/**
 * Runs messaging worker rounds against the E2E database until nothing is due (docs/PHASE5_STEP7_PLAN.md §9): the
 * real log-only SMS driver, and e-mail through nodemailer's in-memory JSON transport — no connection is opened.
 * Started by phase5zz-messaging.spec.ts with `tsx --conditions=react-server`, like `npm run worker`.
 */
import nodemailer from "nodemailer";
import { defaultDrivers, type TransportFactory } from "@/server/modules/messaging/drivers";
import { runRound } from "@/server/modules/messaging/worker";
import { prisma } from "@/server/db";

async function main() {
  if (!/e2e/i.test(new URL(process.env.DATABASE_URL ?? "").pathname)) throw new Error("Refusing a database whose name does not contain 'e2e'");
  const transport = (() => nodemailer.createTransport({ jsonTransport: true })) as unknown as TransportFactory;
  const drivers = defaultDrivers(process.env, { transport });
  const total = { sent: 0, retried: 0, failed: 0 };
  for (;;) {
    const r = await runRound(drivers);
    total.sent += r.sent; total.retried += r.retried; total.failed += r.failed;
    if (!r.claimed) break;
  }
  console.log(`RESULT ${JSON.stringify(total)}`);
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
