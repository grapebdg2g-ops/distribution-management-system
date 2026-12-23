import { z } from "zod";
import { decimalStr, id, isoDate, moneyInput, optionalId, optionalText } from "./common";

/** Phase 5 Step 4 (docs/PHASE5_PLAN.md M3, §19 G1–G9). */

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Choose a month");

/** A rule is for one SR / DSR or the default of one rep type (G6). Basis is always NET_COLLECTED_SALES. */
export const commissionRuleSchema = z.object({
  repId: optionalId,
  repType: z.enum(["SR", "DSR"]).optional().nullable().transform((v) => v || null),
  rate: decimalStr("Rate (%)", 4, { max: 100 }),
  effectiveFrom: isoDate,
  effectiveTo: z.union([z.literal(""), isoDate]).optional().nullable().transform((v) => v || null),
  note: optionalText(300),
}).refine((v) => !!v.repId !== !!v.repType, { message: "Choose one SR / DSR, or a rep type for the default rate", path: ["repId"] })
  .refine((v) => !v.effectiveTo || v.effectiveTo >= v.effectiveFrom, { message: "Ends before it starts", path: ["effectiveTo"] });

/** Unused rules may be corrected; a rule used by a statement is only ended (effectiveTo set once). */
export const commissionRuleUpdateSchema = z.object({
  rate: decimalStr("Rate (%)", 4, { max: 100 }).optional(),
  effectiveFrom: isoDate.optional(),
  effectiveTo: z.union([z.literal(""), isoDate]).optional().nullable().transform((v) => (v === undefined ? undefined : v || null)),
  note: optionalText(300),
});

export const statementCalcSchema = z.object({ repId: id("the SR / DSR"), month });

export const commissionPaymentSchema = z.object({
  date: isoDate,
  repId: id("the SR / DSR"),
  moneyAccountId: id("the account the money is paid from"),
  amount: moneyInput("Amount", { positive: true }),
  reference: optionalText(100),
  note: optionalText(300),
  /** Overdraw policy (Phase 2): reason when the account would go below zero. */
  overdrawReason: optionalText(300),
});

/** OD-36: why a commission payment is reversed (at least 5 characters, as in the database). */
export const commissionPaymentReverseSchema = z.object({ reason: z.string().trim().min(5, "Give a reason (at least 5 characters)").max(300) });
