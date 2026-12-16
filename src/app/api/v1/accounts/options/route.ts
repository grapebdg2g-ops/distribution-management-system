import { z } from "zod";
import { handler } from "@/server/http/handler";
import { accountOptions } from "@/server/modules/accounting/coa";

/** Restricted accounts are filtered on the server (D9, D10, C3). */
export const GET = handler(
  { permission: ["accounting", "VIEW"], query: z.object({ purpose: z.enum(["jv", "counter", "expense-category", "income-category", "parent"]).default("jv") }) },
  async ({ query }) => accountOptions(query.purpose),
);
