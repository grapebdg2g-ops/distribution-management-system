import { z } from "zod";
import { bdMobile, id, isoDate, moneyInput, optionalCode, optionalEmail, optionalText, requiredText, statusField } from "./common";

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
  area: optionalText(100),
  type: z.enum(customerTypes, { error: "Select the customer type" }),
  defaultTier: z.enum(priceTiers, { error: "Select the default price tier" }),
  creditLimit: moneyInput("Credit limit").default("0"),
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
});
export type RepInput = z.infer<typeof repSchema>;

export { statusField };
