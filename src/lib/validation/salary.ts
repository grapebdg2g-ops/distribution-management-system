import { z } from "zod";
import { id, isoDate, moneyInput, optionalText, requiredText } from "./common";
import { isValidISODate } from "../dates";

/**
 * Phase 5 Step 6c (docs/PHASE5_STEP6C_PLAN.md §5; parent plan §4.2, §6): salary structures, sheet edits and the
 * whole-sheet reversal. Amounts are strings with at most 2 decimals (more decimals are refused, never rounded).
 */

export const salaryMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Enter a month as YYYY-MM");

const componentType = z.enum(["ALLOWANCE", "DEDUCTION"]);

/** A recurring component of a structure (S2). */
export const structureComponentSchema = z.strictObject({
  name: requiredText("Component name", 80),
  type: componentType,
  amount: moneyInput("Amount", { positive: true }),
  note: optionalText(300),
});

/** S4: a structure starts on a month's first day. */
const firstOfMonth = isoDate
  .refine((v) => isValidISODate(v), { message: "Enter a valid date" })
  .refine((v) => v.endsWith("-01"), { message: "A salary structure starts on the first day of a month" });

export const structureSchema = z.strictObject({
  employeeId: id("an employee"),
  effectiveFrom: firstOfMonth,
  gross: moneyInput("Gross salary"),
  note: optionalText(300),
  components: z.array(structureComponentSchema).max(30).default([]),
});
export type StructureInput = z.infer<typeof structureSchema>;

export const structureUpdateSchema = z.strictObject({
  effectiveFrom: firstOfMonth,
  gross: moneyInput("Gross salary"),
  note: optionalText(300),
  components: z.array(structureComponentSchema).max(30).default([]),
});

export const generateSheetSchema = z.strictObject({ month: salaryMonth });

/** A one-time component of a draft line (S2); an adjustment of an earlier posted sheet names it (S8). */
export const oneTimeComponentSchema = z.strictObject({
  name: requiredText("Component name", 80),
  type: componentType,
  amount: moneyInput("Amount", { positive: true }),
  note: optionalText(300),
  adjustsSheetId: z.string().trim().max(40).optional().nullable().transform((v) => v || null),
});

export const lineEditSchema = z.strictObject({
  components: z.array(oneTimeComponentSchema).max(30),
  note: optionalText(300),
  /** Optimistic version: the sheet's calculatedAt as last read. */
  expectedCalculatedAt: z.string().max(40).optional(),
});

export const recalculateSchema = z.strictObject({ confirm: z.boolean().default(false) });

export const sheetReverseSchema = z.strictObject({
  reason: requiredText("Reason", 300),
});
