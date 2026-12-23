import "server-only";
import { withTx, type Db, type Tx } from "../../db";
import { getSettings } from "../settings/service";
import { customerBalance } from "../../posting/ledger";
import { D, dec, formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { sanitiseError } from "@/lib/messaging";
import { enqueueMessages, type MessageDraft } from "./outbox";
import { messagingSecrets } from "./config";

/**
 * The Phase 5 messaging events (P5-Q16; docs/PHASE5_STEP7_PLAN.md §5). Each builds drafts for the outbox; nothing
 * here throws because of messaging.
 */

async function companyName(db: Db) {
  return (await db.company.findFirst({ select: { name: true } }))?.name ?? "";
}

/**
 * Payment received → customer, when a collection is posted: an office collection or a posted field collection
 * (both create their money receipt here). A payment taken at the sale itself is part of the invoice, and invoice
 * messages are not in Phase 5, so the caller does not queue one for it. Runs inside the collection's transaction:
 * a rolled-back collection leaves no message.
 */
export async function queuePaymentReceived(tx: Tx, p: { paymentId: string; receiptNo: string; customerId: string; date: string; amount: string; userId: string }) {
  await tx.$executeRaw`SAVEPOINT dms_messaging_event`;
  try {
    const r = await paymentDrafts(tx, p);
    await tx.$executeRaw`RELEASE SAVEPOINT dms_messaging_event`;
    return r;
  } catch (e) {
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT dms_messaging_event`;
    await tx.$executeRaw`RELEASE SAVEPOINT dms_messaging_event`;
    console.error(`[messaging] payment message not queued: ${sanitiseError(e, messagingSecrets())}`);
    return null;
  }
}

async function paymentDrafts(tx: Tx, p: { paymentId: string; receiptNo: string; customerId: string; date: string; amount: string; userId: string }) {
  const s = await getSettings(tx);
  const channels = ([["SMS", s["notify.smsPayment"]], ["EMAIL", s["notify.emailPayment"]]] as const).filter(([, on]) => on).map(([c]) => c);
  if (!channels.length) return null;
  const c = await tx.customer.findUnique({ where: { id: p.customerId }, select: { id: true, name: true, mobile: true, email: true, isWalkIn: true, smsOptOut: true, emailOptOut: true } });
  if (!c || c.isWalkIn) return null;
  const due = D.max(await customerBalance(tx, c.id), dec(0));
  const values = { customer_name: c.name, receipt_no: p.receiptNo, amount: formatBDT(p.amount), date: formatDate(p.date), due: formatBDT(due), company: await companyName(tx) };
  const drafts: MessageDraft[] = [];
  for (const channel of channels) {
    if (channel === "SMS" ? c.smsOptOut : c.emailOptOut) continue; // the customer opted out of this channel
    drafts.push({
      event: "PAYMENT_RECEIVED", channel, recipient: channel === "SMS" ? c.mobile : c.email, values,
      dedupKey: `PAYMENT_RECEIVED:${p.paymentId}:${channel}`, entity: "SalesPayment", entityId: p.paymentId, customerId: c.id, createdById: p.userId,
    });
  }
  return enqueueMessages(tx, drafts);
}

export interface LowStockAlert {
  productId: string;
  code: string;
  name: string;
  qty: string;
  minStock: string;
  unit: string;
}

/**
 * Low-stock alert → staff (active users who can view stock), queued after the posting has committed, at the same
 * moment as the in-app notice. `source` is the posted document: one alert per document, product, user and channel.
 */
export async function queueLowStock(source: { entity: string; id: string }, alerts: LowStockAlert[]) {
  if (!alerts.length) return null;
  try {
    return await withTx(async (tx) => {
      const s = await getSettings(tx);
      const channels = ([["SMS", s["notify.lowStockSms"]], ["EMAIL", s["notify.lowStockEmail"]]] as const).filter(([, on]) => on).map(([c]) => c);
      if (!channels.length) return null;
      const staff = await tx.user.findMany({
        where: { status: "ACTIVE", OR: [{ role: { code: "SUPER_ADMIN" } }, { role: { permissions: { some: { permission: { module: "stock", action: "VIEW" } } } } }] },
        select: { id: true, mobile: true, email: true },
        orderBy: { id: "asc" },
      });
      if (!staff.length) return null;
      const company = await companyName(tx);
      const drafts: MessageDraft[] = [];
      for (const a of alerts) {
        const values = { product_code: a.code, product_name: a.name, qty: a.qty, min_stock: a.minStock, unit: a.unit, company };
        for (const u of staff) {
          for (const channel of channels) {
            const recipient = channel === "SMS" ? u.mobile : u.email;
            if (!recipient) continue; // staff without a mobile / e-mail are not messaged on that channel
            drafts.push({
              event: "LOW_STOCK", channel, recipient, values, userId: u.id,
              dedupKey: `LOW_STOCK:${source.entity}:${source.id}:${a.productId}:${u.id}:${channel}`, entity: source.entity, entityId: source.id,
            });
          }
        }
      }
      return enqueueMessages(tx, drafts);
    });
  } catch (e) {
    console.error(`[messaging] low-stock alerts not queued: ${sanitiseError(e, messagingSecrets())}`);
    return null;
  }
}
