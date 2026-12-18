import { z } from "zod";
import { id, isoDate, moneyInput, optionalId, optionalText, qtyInput } from "./common";

export const saleChannels = ["WHOLESALE", "RETAIL"] as const;

/** Signed amount (round-off), up to 2 decimals. */
const signedMoney = (label: string) =>
  z.preprocess((v) => (typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : v),
    z.string().regex(/^-?\d{1,2}(\.\d{1,2})?$/, `${label}: enter an amount with up to 2 decimals`)).default("0");

export const saleItemSchema = z.object({
  productId: id("a product"),
  qty: qtyInput(),
  /** Omit (or send the resolved price) to charge the list price. A different rate needs sales:APPROVE (decision Q1). */
  rate: moneyInput("Rate").optional().nullable(),
  /** Item discount in ৳ for the whole line (decision Q8: no extra permission needed). */
  discount: moneyInput("Item discount").default("0"),
});

/**
 * P5-Q4 / B6: the SR/DSR of an order or invoice is never chosen by hand: it is the customer's assigned rep
 * (for an invoice, stamped at posting). A request naming one is refused.
 */
export const noManualRep = z.unknown()
  .refine((v) => v === undefined || v === null || v === "", { message: "The SR/DSR is taken automatically from the customer's assignment and cannot be chosen" })
  .transform(() => undefined).optional();

export const saleSchema = z.object({
  date: isoDate,
  customerId: id("the customer"),
  channel: z.enum(saleChannels, { error: "Select wholesale or retail" }),
  salesRepId: noManualRep,
  orderId: optionalId,
  note: optionalText(500),
  invoiceDiscount: moneyInput("Invoice discount").default("0"),
  deliveryCharge: moneyInput("Delivery charge").default("0"),
  roundOff: signedMoney("Round-off"),
  items: z.array(saleItemSchema).min(1, "Add at least one product").max(200),
});
export type SaleInput = z.infer<typeof saleSchema>;

export const postSaleSchema = z.object({
  paidAmount: moneyInput("Paid amount").default("0"),
  moneyAccountId: optionalId,
  reference: optionalText(100),
  /** Re-date the draft to today when it was refused as back-dated (Option A). */
  useTodayDate: z.boolean().optional().default(false),
}).refine((v) => Number(v.paidAmount) === 0 || !!v.moneyAccountId, { message: "Select the account the money goes into", path: ["moneyAccountId"] });

export const saleApprovalRequestSchema = z.object({
  type: z.enum(["PRICE_BELOW_COST", "CREDIT_LIMIT_OVERRIDE"]),
  reason: z.string().trim().min(5, "Give a reason (at least 5 characters)").max(300),
  /** Credit override: the amount to be paid at posting, so the approver sees the real exposure. */
  paidAmount: moneyInput("Paid amount").default("0"),
});

export const deliverySchema = z.object({ status: z.enum(["PACKED", "DISPATCHED", "DELIVERED"]) });

export const saleReverseSchema = z.object({
  date: isoDate,
  reason: z.string().trim().min(5, "Give a reason (at least 5 characters)").max(300),
  /** Refunding the payment at sale may overdraw the account: allowed only by policy + permission. */
  overdrawReason: optionalText(300),
});

export const collectionSchema = z.object({
  date: isoDate,
  customerId: id("the customer"),
  moneyAccountId: id("the account the money goes into"),
  amount: moneyInput("Amount", { positive: true }),
  /** Phase 5 D3: the customer's active SR/DSR is recorded at posting, for reports only; it cannot be chosen. */
  collectedByRepId: noManualRep,
  reference: optionalText(100),
  note: optionalText(300),
  /** Allocate to these invoices first (in this order), then oldest first. */
  saleIds: z.array(z.string().trim().max(40)).max(100).default([]),
  /** Only allocate to the chosen invoices; leave the rest as the customer's credit. */
  onlyChosen: z.boolean().optional().default(false),
  confirmDuplicate: z.boolean().optional().default(false),
});

export const allocateCreditSchema = z.object({
  saleIds: z.array(z.string().trim().max(40)).max(100).default([]),
});

export const collectionReverseSchema = z.object({
  date: isoDate,
  reason: z.string().trim().min(5, "Give a reason (at least 5 characters)").max(300),
  /** Taking the money back out may overdraw the account: allowed only by policy + permission. */
  overdrawReason: optionalText(300),
});

export const salesReturnSchema = z.object({
  date: isoDate,
  saleId: id("the invoice"),
  restock: z.boolean().default(true),
  /** Null = credit the customer's account (registered customers only); set = refund from this money account. */
  refundAccountId: optionalId,
  reason: optionalText(300),
  items: z.array(z.object({ saleItemId: id("the invoice line"), qty: qtyInput() })).min(1, "Return at least one line").max(200),
});

export const postReturnSchema = z.object({
  useTodayDate: z.boolean().optional().default(false),
  overdrawReason: optionalText(300),
}).default({ useTodayDate: false, overdrawReason: null });

/** Sales order (plan §1.3). Prices and rate rules as for invoices (decision Q1); nothing is reserved (Q3). */
export const salesOrderSchema = z.object({
  date: isoDate,
  customerId: id("the customer"),
  channel: z.enum(saleChannels, { error: "Select wholesale or retail" }),
  salesRepId: noManualRep,
  deliveryDate: z.preprocess((v) => (v === "" ? null : v), isoDate.nullable().optional()),
  note: optionalText(500),
  items: z.array(saleItemSchema).min(1, "Add at least one product").max(200),
}).refine((v) => !v.deliveryDate || v.deliveryDate >= v.date, { message: "Delivery cannot be before the order date", path: ["deliveryDate"] });
export type SalesOrderInput = z.infer<typeof salesOrderSchema>;

export const orderCancelSchema = z.object({ reason: z.string().trim().min(5, "Give a reason (at least 5 characters)").max(300) });
