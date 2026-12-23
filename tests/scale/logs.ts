import { ownerDb } from "../owner-db";

/** Log sizes of many years of use. They are written directly: a log row stands alone, and its age has to be chosen. */
export const LOG_ROWS = { audit_logs: 1_000_000, sms_logs: 300_000, login_history: 100_000, notifications: 100_000 };

/** Fills the four logs once, spread over two years. Test database only. */
export async function fillLogs() {
  const [{ n }] = await ownerDb.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "sms_logs" WHERE "id" LIKE 'load-%'`;
  if (n > 0) return;
  const at = `now() at time zone 'utc' - g * interval '1 second' * (63072000.0 / :rows)`;
  const fill = async (table: keyof typeof LOG_ROWS, select: string) => {
    await ownerDb.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
      await tx.$executeRawUnsafe(`INSERT INTO "${table}" ${select}`.replaceAll(":at", at).replaceAll(":rows", String(LOG_ROWS[table])));
      await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
    }, { timeout: 600_000 });
  };
  const u = `(SELECT array_agg("id" ORDER BY "id") AS ids, count(*)::int AS c FROM "users") u`, c = `(SELECT array_agg("id" ORDER BY "id") AS ids, count(*)::int AS c FROM "customers" WHERE NOT "isWalkIn") c`;
  await fill("audit_logs", `("id", "userId", "action", "entity", "entityId", "before", "after", "ip", "requestId", "createdAt")
    SELECT 'load-' || g, u.ids[1 + g % u.c], (ARRAY['CREATE','UPDATE','POST','EXPORT','REVERSE'])[1 + g % 5], (ARRAY['Sale','Purchase','SalesPayment','Product','Customer','Voucher','Setting'])[1 + g % 7],
      md5(g::text), NULL, jsonb_build_object('total', g, 'note', repeat('x', 200)), '10.0.0.' || g % 250, md5('r' || g), :at FROM generate_series(1, :rows) g, ${u}`);
  await fill("sms_logs", `("id", "channel", "recipient", "subject", "body", "templateCode", "entity", "entityId", "status", "providerRef", "error", "attempts", "createdAt", "sentAt", "event", "dedupKey", "customerId")
    SELECT 'load-' || g, (CASE WHEN g % 4 = 0 THEN 'EMAIL' ELSE 'SMS' END)::"Channel", CASE WHEN g % 4 = 0 THEN 'shop' || g % 480 || '@example.invalid' ELSE '018' || lpad((g % 480)::text, 8, '0') END,
      CASE WHEN g % 4 = 0 THEN 'Payment received' END, 'We received your payment. ' || repeat('x', 120), 'PAYMENT_RECEIVED', 'SalesPayment', md5(g::text),
      (CASE WHEN g % 50 = 0 THEN 'FAILED' ELSE 'SENT' END)::"MessageStatus", CASE WHEN g % 50 = 0 THEN NULL WHEN g % 4 = 0 THEN 'x' ELSE 'LOG_ONLY' END, CASE WHEN g % 50 = 0 THEN 'Refused' END, 1,
      :at, CASE WHEN g % 50 = 0 THEN NULL ELSE :at END, 'PAYMENT_RECEIVED', 'PAYMENT_RECEIVED:load-' || g, c.ids[1 + g % c.c] FROM generate_series(1, :rows) g, ${c}`);
  await fill("login_history", `("id", "userId", "username", "success", "ip", "createdAt")
    SELECT 'load-' || g, u.ids[1 + g % u.c], 'user' || g % 40, g % 20 <> 0, '10.0.0.' || g % 250, :at FROM generate_series(1, :rows) g, ${u}`);
  await fill("notifications", `("id", "userId", "type", "title", "createdAt", "readAt")
    SELECT 'load-' || g, u.ids[1 + g % u.c], 'LOW_STOCK', 'Low stock ' || g, :at, CASE WHEN g % 10 <> 0 THEN :at END FROM generate_series(1, :rows) g, ${u}`);
  await ownerDb.$executeRawUnsafe("VACUUM ANALYZE");
}
