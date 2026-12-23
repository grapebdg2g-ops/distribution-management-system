import { z } from "zod";
import { handler } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { createTarget, targetAchievementReport } from "@/server/modules/sr/targets";
import { targetQuerySchema } from "@/lib/validation/targets";

/** Target achievement per SR/DSR and month (at most 24 months, U5); SR self-service accounts get their own rep only (T7). */
export const GET = handler({ permission: ["sr", "VIEW"], query: targetQuerySchema, selfService: true }, async ({ auth, query }) => targetAchievementReport(query, scopeOf(auth)));

/** T3, T5, T6, T8: a new monthly target with sr:EDIT (never by a self-service account). */
export const POST = handler({ permission: ["sr", "EDIT"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => createTarget(auth, body, meta));
