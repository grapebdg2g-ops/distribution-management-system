import { z } from "zod";
import { handler } from "@/server/http/handler";
import { reverseSheet } from "@/server/modules/salary/reversals";

/**
 * Whole-sheet reversal (P3: only while no payment was ever recorded on it). Above the approval threshold it becomes a
 * SALARY_SHEET_REVERSAL request; a user with a line on the sheet may neither reverse nor approve it (OD-1, DB-checked).
 */
export const POST = handler({ permission: ["salary", "APPROVE"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => reverseSheet(auth, params.id, body, meta));
