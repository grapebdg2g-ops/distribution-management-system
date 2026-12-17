import { z } from "zod";
import { id, isoDate, moneyInput, optionalText } from "./common";
import { noManualRep } from "./sales";

/**
 * Phase 5 Step 3 (docs/PHASE5_PLAN.md M2). No SR/DSR is accepted from the client on any of these documents: a field
 * collection takes the customer's assigned rep (C1, D1); deposits, write-offs and offsets name the rep whose cash they
 * settle, which is the document's subject, not an attribution.
 */
const reason = (label = "Reason") => z.string().trim().min(5, `${label}: at least 5 characters`).max(300);

export const fieldCollectionSchema = z.object({
  date: isoDate,
  customerId: id("the customer"),
  amount: moneyInput("Amount", { positive: true }),
  reference: optionalText(100),
  note: optionalText(300),
  /** Invoices to settle first (in this order) when the collection is posted; then oldest first. */
  saleIds: z.array(z.string().trim().max(40)).max(100).default([]),
  entryRepId: noManualRep,
});

export const cancelSchema = z.object({ reason: reason() });

export const srReverseSchema = z.object({
  reason: reason(),
  /** A deposit reversal takes money back out of the account: overdraw policy (Phase 2). */
  overdrawReason: optionalText(300),
});

export const depositSchema = z.object({
  date: isoDate,
  repId: id("the SR / DSR"),
  moneyAccountId: id("the account the money goes into"),
  amount: moneyInput("Amount", { positive: true }),
  reference: optionalText(100),
  note: optionalText(300),
});

export const srAdjustmentSchema = z.object({
  date: isoDate,
  repId: id("the SR / DSR"),
  amount: moneyInput("Amount", { positive: true }),
  reason: reason(),
});
