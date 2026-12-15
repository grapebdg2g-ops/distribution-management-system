import { z } from "zod";
import { costInput, id, isoDate, moneyInput, optionalId, optionalText, qtyInput, requiredText } from "./common";

export const purchaseItemSchema = z.object({
  productId: id("a product"),
  qty: qtyInput(),
  rate: costInput("Rate"),
  discount: moneyInput("Discount").default("0"),
});

export const purchaseCostSchema = z.object({
  description: requiredText("Cost description", 100),
  amount: moneyInput("Cost amount", { positive: true }),
  paidFromAccountId: optionalId, // null = billed by the supplier
});

export const purchaseSchema = z.object({
  date: isoDate,
  supplierId: id("a supplier"),
  supplierInvoiceNo: z.string().trim().max(50).optional().nullable().transform((v) => v || null),
  note: optionalText(500),
  discount: moneyInput("Invoice discount").default("0"),
  items: z.array(purchaseItemSchema).min(1, "Add at least one product").max(300),
  costs: z.array(purchaseCostSchema).max(20).default([]),
});
export type PurchaseInput = z.infer<typeof purchaseSchema>;

/** Optional payment made at the moment of posting. */
export const postPurchaseSchema = z.object({
  paidAmount: moneyInput("Paid amount").default("0"),
  moneyAccountId: optionalId,
  reference: optionalText(100),
  /** Allow a money account to go below zero (only with the override permission and policy). */
  overdrawReason: optionalText(300),
  /** Re-date the draft to today when it was refused as back-dated (Option A). */
  useTodayDate: z.boolean().optional().default(false),
}).refine((v) => Number(v.paidAmount) === 0 || !!v.moneyAccountId, { message: "Select the account the payment comes from", path: ["moneyAccountId"] });

/** Posting a draft return or submitting a draft adjustment: optionally re-date it to today. */
export const redateSchema = z.object({ useTodayDate: z.boolean().optional().default(false) }).default({ useTodayDate: false });

export const reverseSchema = z.object({
  date: isoDate,
  reason: z.string().trim().min(5, "Give a reason (at least 5 characters)").max(300),
});

export const supplierPaymentSchema = z.object({
  supplierId: id("a supplier"),
  date: isoDate,
  moneyAccountId: id("the account the money comes from"),
  amount: moneyInput("Amount", { positive: true }),
  reference: optionalText(100),
  note: optionalText(300),
  /** Pay this purchase first; the rest goes to the oldest dues. */
  purchaseId: optionalId,
  /** The user confirmed that a similar recent payment is not a duplicate. */
  confirmDuplicate: z.boolean().default(false),
  /** Allow the money account to go below zero (only with the override permission and policy). */
  overdrawReason: optionalText(300),
});

export const purchaseReturnSchema = z.object({
  purchaseId: id("the purchase"),
  date: isoDate,
  reason: requiredText("Reason", 300),
  refundAccountId: optionalId, // null = reduce what we owe the supplier
  items: z.array(z.object({ purchaseItemId: id("a purchase line"), qty: qtyInput("Return quantity") })).min(1, "Return at least one product").max(300),
});
export type PurchaseReturnInput = z.infer<typeof purchaseReturnSchema>;
