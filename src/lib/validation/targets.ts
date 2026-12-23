import { z } from "zod";
import { id, moneyInput, optionalText } from "./common";

/** Phase 5 Step 5 — targets (docs/PHASE5_STEP5_PLAN.md, T1–T15, U1–U5). */

export const targetMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Choose a month");

/** A new monthly target for one SR / DSR (T3, T6, T8). Both amounts ≥ 0, ৳ with 2 decimals. */
export const targetCreateSchema = z.strictObject({
  repId: id("the SR / DSR"),
  month: targetMonth,
  salesTarget: moneyInput("Sales target"),
  collectionTarget: moneyInput("Collection target"),
  note: optionalText(300),
});

/** A change to an unfrozen target: amounts and note only (rep and month never change); `expectedUpdatedAt` is the
 *  version the user saw (the target's last change time), so a concurrent change is refused instead of lost. */
export const targetUpdateSchema = z.strictObject({
  salesTarget: moneyInput("Sales target").optional(),
  collectionTarget: moneyInput("Collection target").optional(),
  /** Omitted = unchanged; empty = cleared. */
  note: optionalText(300).optional(),
  expectedUpdatedAt: z.string({ error: "Reload the target and try again" }).min(1, "Reload the target and try again").max(40),
});

/** List and CSV filters (U5: at most 24 months per request). */
export const MAX_RANGE_MONTHS = 24;
export const targetQuerySchema = z.object({
  from: targetMonth.optional(),
  to: targetMonth.optional(),
  month: targetMonth.optional(),
  repId: z.string().trim().max(40).optional(),
  repType: z.enum(["SR", "DSR"]).optional(),
  areaId: z.string().trim().max(40).optional(),
  supervisorId: z.string().trim().max(40).optional(),
  repStatus: z.enum(["ACTIVE", "INACTIVE"]).optional(),
});

export const targetDetailSchema = z.object({ repId: id("the SR / DSR"), month: targetMonth });
