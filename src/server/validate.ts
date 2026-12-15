import "server-only";
import { z, type ZodType } from "zod";
import { AppError } from "./errors";

/** Validate input; failures become VALIDATION_ERROR with per-field messages (what forms display). */
export function parseInput<T>(schema: ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  throw new AppError("VALIDATION_ERROR", r.error.issues[0]?.message ?? "Invalid input", {
    fieldErrors: z.flattenError(r.error).fieldErrors,
    issues: r.error.issues,
  });
}
