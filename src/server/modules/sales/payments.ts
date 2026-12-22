import "server-only";
import { randomUUID } from "node:crypto";
import type { Tx } from "../../db";
import { AppError, notFound } from "../../errors";
import { audit } from "../../audit";
import type { AuthContext } from "../../auth/session";
import { postJournal } from "../../posting/journal";
import { nextDocNumber } from "../../posting/numbering";
import { D, dec, money, moneyStr, type Dec } from "@/lib/money";
import { isoToDbDate } from "@/lib/dates";
import { refreshPaymentStatus, saleDues } from "./dues";
import { queuePaymentReceived } from "../messaging/events";

type Meta = { ip?: string | null; requestId?: string | null };

export type SalesPaymentArgs = {
  customerId: string; date: string; amount: string;
  /** The cash / bank / mobile account the money goes into; null only for a posted field collection (fieldRepId). */
  moneyAccountId: string | null;
  /** Phase 5 M2: a field collection the rep still holds: Dr 1250 SR/DSR Receivable (this rep) instead of a money account. */
  fieldRepId?: string | null;
  collectedByRepId?: string | null; reference?: string | null; note?: string | null;
  /** Payment taken when this invoice was posted: allocated to it in full, never elsewhere. */
  atSaleId?: string | null;
  /** Allocate to these invoices first, in this order. */
  preferSaleIds?: string[];
  /** Allocate only to the preferred invoices; the rest stays as the customer's credit. */
  onlyPreferred?: boolean;
};

/**
 * Record money received from a customer: Dr money account / Cr AR (customer), then allocate it to
 * open invoices (chosen first, then oldest first). An unallocated remainder stays as the customer's
 * credit balance (decision 4). The customer row is locked so allocations never race.
 * Callers check permissions, the walk-in rules and duplicates.
 */
export async function createSalesPayment(tx: Tx, actor: AuthContext, a: SalesPaymentArgs, meta: Meta) {
  const acc = a.fieldRepId ? null : a.moneyAccountId ? await tx.moneyAccount.findUnique({ where: { id: a.moneyAccountId } }) : null;
  if (!a.fieldRepId && (!acc || !acc.isActive)) throw new AppError("VALIDATION_ERROR", "Select an active money account", { fieldErrors: { moneyAccountId: ["Select an active account"] } });
  await tx.$queryRaw`SELECT "id" FROM "customers" WHERE "id" = ${a.customerId} FOR UPDATE`;
  const customer = await tx.customer.findUnique({ where: { id: a.customerId } });
  if (!customer) throw notFound("Customer");
  const amount = money(dec(a.amount));
  if (amount.lte(0)) throw new AppError("VALIDATION_ERROR", "The amount must be greater than zero", { fieldErrors: { amount: ["Must be greater than zero"] } });

  const paymentId = randomUUID();
  const receiptNo = await nextDocNumber(tx, "SALES_PAYMENT", a.date);
  const je = await postJournal(tx, {
    date: a.date, source: a.fieldRepId ? "SR_COLLECTION" : "CUSTOMER_COLLECTION", sourceId: paymentId, userId: actor.user.id,
    narration: `${a.atSaleId ? "Payment at sale" : a.fieldRepId ? "Field collection" : "Collection"} ${receiptNo} from ${customer.name}${a.reference ? ` (ref ${a.reference})` : ""}`,
    lines: [
      a.fieldRepId ? { account: { key: "SR_RECEIVABLE" }, debit: amount, salesRepId: a.fieldRepId } : { account: { id: acc!.coaId }, debit: amount },
      { account: { key: "AR" }, credit: amount, customerId: a.customerId },
    ],
  });
  await tx.salesPayment.create({
    data: {
      id: paymentId, receiptNo, date: isoToDbDate(a.date), customerId: a.customerId, moneyAccountId: acc?.id ?? null, amount: moneyStr(amount),
      collectedByRepId: a.collectedByRepId ?? null, reference: a.reference ?? null, note: a.note ?? null,
      atSaleId: a.atSaleId ?? null, journalEntryId: je.id, createdById: actor.user.id,
    },
  });

  const allocations = await allocatePayment(tx, paymentId, a.customerId, amount, a.atSaleId ? [a.atSaleId] : (a.preferSaleIds ?? []), !!a.atSaleId || !!a.onlyPreferred, a.date);
  const allocated = allocations.reduce((s, x) => s.plus(x.amount), new D(0));
  await audit(tx, {
    userId: actor.user.id, action: a.atSaleId ? "PAYMENT_AT_SALE" : "CREATE", entity: "SalesPayment", entityId: paymentId,
    after: { receiptNo, customerId: a.customerId, date: a.date, amount: moneyStr(amount), moneyAccount: acc?.name ?? null, fieldRepId: a.fieldRepId ?? null, collectedByRepId: a.collectedByRepId ?? null, reference: a.reference ?? null, atSaleId: a.atSaleId ?? null, allocations: allocations.map((x) => ({ saleId: x.saleId, amount: moneyStr(x.amount) })), credit: moneyStr(amount.minus(allocated)) },
    ...meta,
  });
  // Phase 5 Step 7: payment received → customer, for a collection (office or field); not for a payment at sale.
  if (!a.atSaleId) await queuePaymentReceived(tx, { paymentId, receiptNo, customerId: a.customerId, date: a.date, amount: moneyStr(amount), userId: actor.user.id });
  return { id: paymentId, receiptNo, allocated: moneyStr(allocated), credit: moneyStr(amount.minus(allocated)) };
}

/**
 * Allocate up to `amount` of a payment to the customer's open invoices (preferred first, then oldest).
 * `allocatedOn` (Phase 5 G8) is the day the allocation is made: the collection's date when allocated with it, the day
 * of applying for a later allocation of customer credit. Commission counts an allocation in that month (M3).
 */
export async function allocatePayment(tx: Tx, paymentId: string, customerId: string, amount: Dec, prefer: string[], onlyPreferred: boolean, allocatedOn: string) {
  const dues = (await saleDues(tx, { customerId, onlyOpen: true })).map((d) => ({ ...d, dueDec: dec(d.due) }));
  const chosen = prefer.map((id) => dues.find((d) => d.id === id)).filter((d): d is (typeof dues)[number] => !!d);
  const ordered = onlyPreferred ? chosen : [...chosen, ...dues.filter((d) => !prefer.includes(d.id))];
  const existing = new Set((await tx.salesPaymentAllocation.findMany({ where: { paymentId }, select: { saleId: true } })).map((x) => x.saleId));
  let left = amount;
  const out: { saleId: string; amount: Dec }[] = [];
  for (const d of ordered) {
    if (left.lte(0)) break;
    if (existing.has(d.id)) continue; // one allocation row per payment and invoice
    const take = D.min(left, d.dueDec);
    if (take.lte(0)) continue;
    await tx.salesPaymentAllocation.create({ data: { paymentId, saleId: d.id, amount: moneyStr(take), allocatedOn: isoToDbDate(allocatedOn) } });
    out.push({ saleId: d.id, amount: take });
    left = left.minus(take);
  }
  await refreshPaymentStatus(tx, out.map((x) => x.saleId));
  return out;
}
