import { z } from "zod";
import { handler } from "@/server/http/handler";
import { createStructure, listStructures } from "@/server/modules/salary/structures";

const q = z.object({ employeeId: z.string().max(40).optional() });

/** Salary structures are salary:VIEW only; SR / DSR self-service accounts are refused (no selfService). */
export const GET = handler({ permission: ["salary", "VIEW"], query: q }, async ({ query }) => ({ rows: await listStructures(query) }));

/** Q2: one structure per employee per effective month; a structure a submitted or posted line uses is locked (DB-checked). */
export const POST = handler({ permission: ["salary", "CREATE"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => createStructure(auth, body, meta));
