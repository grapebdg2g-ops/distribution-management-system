import { z } from "zod";

const optionalEmail = z.union([z.literal(""), z.email("Enter a valid email")]).optional().transform((v) => (v ? v.toLowerCase() : null));
const bdMobile = z
  .string()
  .trim()
  .regex(/^(\+?880|0)1[3-9]\d{8}$/, "Enter a valid Bangladeshi mobile number (e.g. 01712345678)");
const optionalMobile = z.union([z.literal(""), bdMobile]).optional().transform((v) => v || null);

export const password = z.string().min(10, "Password must be at least 10 characters").max(128)
  .regex(/[A-Za-z]/, "Password must contain a letter").regex(/\d/, "Password must contain a number");

export const createUserSchema = z.object({
  username: z.string().trim().toLowerCase().min(3, "At least 3 characters").max(50).regex(/^[a-z0-9._-]+$/, "Use letters, numbers, dot, dash or underscore"),
  fullName: z.string().trim().min(2, "Full name is required").max(100),
  email: optionalEmail,
  mobile: optionalMobile,
  roleId: z.string().min(1, "Select a role"),
  password,
  mustChangePassword: z.boolean().default(true),
});

export const updateUserSchema = z.object({
  fullName: z.string().trim().min(2).max(100).optional(),
  email: optionalEmail,
  mobile: optionalMobile,
  roleId: z.string().min(1).optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
});

export const resetPasswordSchema = z.object({ password });

export const roleSchema = z.object({
  name: z.string().trim().min(2, "Role name is required").max(60),
  description: z.string().trim().max(300).optional().transform((v) => v || null),
  permissions: z.array(z.string().regex(/^[a-z][a-z_]*:[A-Z]+$/)).max(500), // module keys may contain "_" (Phase 5 field_collections); each key is still checked against the catalogue
});
