import { z } from "zod";
import { bdMobile, isoDate, optionalEmail, optionalId, optionalText, requiredText, statusField } from "./common";
import { isValidISODate } from "../dates";

/** An optional calendar date ("" or null = none). */
const optionalDate = (label: string) => z
  .union([z.literal(""), isoDate])
  .optional()
  .nullable()
  .transform((v) => v || null)
  .refine((v) => v === null || isValidISODate(v), { message: `Enter a valid ${label}` });

/**
 * Employee profile (docs/PHASE5_STEP6_PLAN.md §4.1, §8.1, §8.2). No NID and no salary field (S13): an unknown key is
 * refused. Department is optional (S1-dept, at most 80 characters, trimmed, empty → none). The exit date is never before
 * the join date. P2 (an exit date for a new or newly inactive employee) is checked by the service, which knows the
 * current row: an employee already inactive without an exit date before P2 (Q2) can still have other fields edited.
 */
export const employeeSchema = z
  .strictObject({
    name: requiredText("Name", 100),
    designation: optionalText(80),
    department: optionalText(80),
    mobile: z.union([z.literal(""), bdMobile]).optional().nullable().transform((v) => v || null),
    email: optionalEmail,
    address: optionalText(300),
    joinDate: optionalDate("join date"),
    exitDate: optionalDate("exit date"),
    status: statusField.default("ACTIVE"),
    /** Required with a deactivation (§8.1: the dialog asks for the exit date and a reason). */
    reason: optionalText(300),
    /** Optimistic version for an edit (the profile's last change). */
    expectedUpdatedAt: z.string().max(40).optional(),
  })
  .refine((v) => !v.joinDate || !v.exitDate || v.exitDate >= v.joinDate, { message: "The exit date cannot be before the join date", path: ["exitDate"] });
export type EmployeeInput = z.infer<typeof employeeSchema>;

/** Link (or unlink with null) a login to an employee who is not an SR/DSR. */
export const employeeUserSchema = z.strictObject({ userId: optionalId });

/** The SR/DSR page's exit date (P2): asked when a rep is made inactive. */
export const repExitDate = optionalDate("exit date");
