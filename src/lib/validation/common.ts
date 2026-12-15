import { z } from "zod";

/** Shared field rules. Numbers travel as strings and are parsed with decimal.js on the server. */

export const bdMobile = z
  .string()
  .trim()
  .regex(/^(\+?880|0)1[3-9]\d{8}$/, "Enter a valid Bangladeshi mobile number (e.g. 01712345678)");

export const optionalEmail = z.union([z.literal(""), z.email("Enter a valid email")]).optional().nullable().transform((v) => (v ? v.toLowerCase() : null));
export const optionalText = (max = 500) => z.string().trim().max(max).optional().nullable().transform((v) => v || null);
export const requiredText = (label: string, max = 150) => z.string({ error: `${label} is required` }).trim().min(1, `${label} is required`).max(max);

const num = (s: unknown) => (typeof s === "number" ? String(s) : typeof s === "string" ? s.trim().replace(/,/g, "") : s);

/** Non-negative amount with up to `dp` decimals, as a string. */
export const decimalStr = (label: string, dp = 2, opts: { positive?: boolean; max?: number } = {}) =>
  z.preprocess(
    num,
    z.string({ error: `${label} is required` })
      .min(1, `${label} is required`)
      .regex(new RegExp(`^\\d{1,12}(\\.\\d{1,${dp}})?$`), `${label}: enter a number with up to ${dp} decimals`)
      .refine((v) => !opts.positive || Number(v) > 0, `${label} must be greater than zero`)
      .refine((v) => opts.max === undefined || Number(v) <= opts.max, `${label} must not exceed ${opts.max}`),
  );

export const moneyInput = (label: string, opts: { positive?: boolean } = {}) => decimalStr(label, 2, opts);
export const costInput = (label: string, opts: { positive?: boolean } = {}) => decimalStr(label, 4, opts);
export const qtyInput = (label = "Quantity") => decimalStr(label, 3, { positive: true });

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date");
export const id = (label: string) => z.string({ error: `Select ${label}` }).trim().min(1, `Select ${label}`).max(40);
export const optionalId = z.string().trim().max(40).optional().nullable().transform((v) => v || null);
export const statusField = z.enum(["ACTIVE", "INACTIVE"]);
/** Codes: letters, digits, dash, underscore, dot; upper-cased. Blank → generated. */
export const optionalCode = z.string().trim().max(30).regex(/^[A-Za-z0-9._-]*$/, "Use letters, numbers, dash, dot or underscore").optional().nullable()
  .transform((v) => (v ? v.toUpperCase() : null));
