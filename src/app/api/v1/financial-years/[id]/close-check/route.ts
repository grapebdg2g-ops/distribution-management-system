import { handler } from "@/server/http/handler";
import { prisma } from "@/server/db";
import { closeCheck } from "@/server/modules/accounting/period";

/** Step 9 (C6): the close preconditions, warnings and the closing entry it would post. */
export const GET = handler({ permission: ["accounting", "VIEW"] }, async ({ params }) => closeCheck(prisma, params.id));
