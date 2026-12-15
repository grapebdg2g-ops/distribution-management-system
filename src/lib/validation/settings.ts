import { z } from "zod";
import { isValidISODate } from "../dates";

const isoDate = z.string().refine(isValidISODate, "Enter a valid date");

export const companySchema = z.object({
  name: z.string().trim().min(2, "Company name is required").max(150),
  address: z.string().trim().max(500).optional().transform((v) => v || null),
  mobile: z.string().trim().max(30).optional().transform((v) => v || null),
  email: z.union([z.literal(""), z.email("Enter a valid email")]).optional().transform((v) => v || null),
  tinNo: z.string().trim().max(30).optional().transform((v) => v || null),
});

export const financialYearSchema = z
  .object({
    name: z.string().trim().min(3, "Name is required").max(30),
    startDate: isoDate,
    endDate: isoDate,
  })
  .refine((v) => v.endDate > v.startDate, { path: ["endDate"], message: "End date must be after start date" });

export const sequenceSchema = z.object({
  prefix: z.string().trim().min(1, "Prefix is required").max(20).regex(/^[A-Za-z0-9/_-]+$/, "Letters, numbers, / - _ only"),
  padding: z.coerce.number().int().min(1).max(12),
  nextNumber: z.coerce.number().int().min(1),
});

export const settingsUpdateSchema = z.object({ values: z.record(z.string(), z.unknown()) });
