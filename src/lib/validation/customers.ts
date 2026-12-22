import { z } from "zod";
import { bdMobile, id, isoDate, moneyInput, optionalCode, optionalEmail, optionalId, optionalText, requiredText, statusField } from "./common";
import { repExitDate } from "./staff";

export const customerTypes = ["WHOLESALE", "RETAIL", "BOTH"] as const;
export const priceTiers = ["WHOLESALE", "RETAIL"] as const;

/** Create / edit a registered customer. Status changes go through activate / deactivate. */
export const customerSchema = z.object({
  code: optionalCode,
  name: requiredText("Name", 150),
  businessName: optionalText(150),
  mobile: bdMobile,
  email: optionalEmail,
  address: optionalText(300),
  area: optionalText(100), // Phase 3 free text (legacy); the UI uses areaId from Phase 5
  areaId: z.string().max(40).optional().nullable().transform((v) => v || null), // Phase 5 managed area (P5-Q3)
  type: z.enum(customerTypes, { error: "Select the customer type" }),
  defaultTier: z.enum(priceTiers, { error: "Select the default price tier" }),
  creditLimit: moneyInput("Credit limit").default("0"),
  // Phase 5 Step 7: no SMS / no e-mail to this customer. Left out, the stored choice is kept.
  smsOptOut: z.boolean().optional(),
  emailOptOut: z.boolean().optional(),
});
export type CustomerInput = z.infer<typeof customerSchema>;

/** The Walk-in Customer: only its descriptive fields can change (decision Q6). */
export const walkInSchema = z.object({
  name: requiredText("Name", 150),
  address: optionalText(300),
  area: optionalText(100),
});

export const customerStatusSchema = z.object({ status: statusField });

export const specialPriceSchema = z
  .object({
    productId: id("a product"),
    price: moneyInput("Special price"),
    validFrom: isoDate.optional().nullable().or(z.literal("")).transform((v) => v || null),
    validTo: isoDate.optional().nullable().or(z.literal("")).transform((v) => v || null),
  })
  .refine((v) => !v.validFrom || !v.validTo || v.validFrom <= v.validTo, { message: "Valid-to must be on or after valid-from", path: ["validTo"] });
export type SpecialPriceInput = z.infer<typeof specialPriceSchema>;

export const repSchema = z.object({
  name: requiredText("Name", 100),
  type: z.enum(["SR", "DSR"], { error: "Select SR or DSR" }),
  mobile: bdMobile,
  status: statusField.default("ACTIVE"),
  // Phase 5 (M1): managed area and, for a DSR, its supervising SR (P5-Q2). Omitted = unchanged on edit.
  areaId: optionalId,
  supervisorId: optionalId,
  // Phase 5 Step 6b (P2): the employee's exit date, required when the rep is made inactive. Omitted = unchanged on edit.
  exitDate: repExitDate,
});

/** Managed area (P5-Q3, B1). */
export const areaSchema = z.object({
  name: requiredText("Area name", 100),
  description: optionalText(300),
});

/** Assign, reassign or unassign a customer's rep (P5-Q4): repId null ends the current assignment. Reason always required. */
export const assignmentSchema = z.object({
  repId: optionalId,
  reason: requiredText("Reason", 300),
});

/** Link (or unlink with null) a user account to an SR/DSR for self-service (P5-Q5). */
export const repUserSchema = z.object({ userId: optionalId });
export type RepInput = z.infer<typeof repSchema>;

export { statusField };
