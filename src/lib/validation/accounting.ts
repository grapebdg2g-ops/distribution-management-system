import { z } from "zod";
import { id, isoDate, moneyInput, optionalId, optionalText, requiredText } from "./common";

/** Phase 4 accounting input rules (docs/PHASE4_PLAN.md). Money travels as strings. */

const accountCode = z.string({ error: "Code is required" }).trim().regex(/^\d{3,8}$/, "Use 3 to 8 digits (e.g. 6150)");

export const accountCreateSchema = z.object({
  code: accountCode,
  name: requiredText("Name", 120),
  parentId: id("the parent group"),
  isGroup: z.boolean().default(false),
});
export type AccountCreateInput = z.infer<typeof accountCreateSchema>;

/** Name always; code and parent only while the account has no postings (D3, C5; the database checks too). */
export const accountUpdateSchema = z.object({
  name: requiredText("Name", 120),
  code: accountCode.optional(),
  parentId: z.string().trim().max(40).optional(),
});

export const moneyAccountKinds = ["CASH", "BANK", "MOBILE_BANKING"] as const;

export const moneyAccountCreateSchema = z.object({
  name: requiredText("Name", 100),
  kind: z.enum(moneyAccountKinds, { error: "Select the kind of account" }),
  bankName: optionalText(100),
  branch: optionalText(100),
  accountNumber: z.string().trim().max(40).regex(/^[0-9A-Za-z -]*$/, "Use digits, letters, spaces or dashes").optional().nullable().transform((v) => v || null),
});
export const moneyAccountUpdateSchema = moneyAccountCreateSchema.omit({ kind: true });

export const categorySchema = z.object({
  name: requiredText("Name", 100),
  coaId: id("the ledger account"),
  isActive: z.boolean().default(true),
});

/** Expense or other income: posted when saved (D5). */
export const expenseIncomeSchema = z.object({
  date: isoDate,
  categoryId: id("a category"),
  moneyAccountId: id("the cash, bank or mobile account"),
  amount: moneyInput("Amount", { positive: true }),
  reference: optionalText(100),
  description: optionalText(500),
  overdraw: z.object({ reason: z.string().trim().max(300).optional().nullable() }).optional().nullable(),
});
export type ExpenseIncomeInput = z.infer<typeof expenseIncomeSchema>;

export const voucherTypes = ["RECEIPT", "PAYMENT", "CONTRA", "JOURNAL"] as const;

export const voucherLineSchema = z.object({
  accountId: id("an account"),
  debit: moneyInput("Debit").default("0"),
  credit: moneyInput("Credit").default("0"),
  customerId: optionalId,
  supplierId: optionalId,
  memo: optionalText(200),
});

export const voucherSchema = z.object({
  type: z.enum(voucherTypes, { error: "Select the voucher type" }),
  date: isoDate,
  narration: requiredText("Narration", 500),
  reference: optionalText(100),
  lines: z.array(voucherLineSchema).min(2, "A voucher needs at least two lines").max(100, "At most 100 lines"),
});
export type VoucherInput = z.infer<typeof voucherSchema>;

export const reasonSchema = z.object({
  reason: requiredText("Reason", 500),
  overdraw: z.object({ reason: z.string().trim().max(300).optional().nullable() }).optional().nullable(),
});

export const postSchema = z.object({
  overdraw: z.object({ reason: z.string().trim().max(300).optional().nullable() }).optional().nullable(),
}).optional().nullable();

export const statementRange = z.object({ from: isoDate, to: isoDate }).refine((v) => v.from <= v.to, { message: "From must be on or before To", path: ["to"] });

/** Step 9 (M7): move the lock date forward (C4). */
export const lockSchema = z.object({ lockedThrough: isoDate });

/** Step 9 (M7, D13): ask to move the lock date back; an empty date removes the lock for the whole year. */
export const unlockRequestSchema = z.object({
  lockedThrough: z.preprocess((v) => (v === "" || v === undefined ? null : v), isoDate.nullable()),
  reason: requiredText("Reason", 500),
});

/** Step 9 (M7, D13, C6): ask to close a financial year. */
export const closeRequestSchema = z.object({ reason: requiredText("Reason", 500) });
