import { z } from "zod";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const registerQuery = z.object({
  tab: z.enum(["sales", "collections", "returns", "profit"]).default("sales"),
  from: day.optional(), to: day.optional(),
  customerId: z.string().max(40).optional(), salesRepId: z.string().max(40).optional(),
  channel: z.enum(["WHOLESALE", "RETAIL"]).optional(), search: z.string().max(100).optional(),
});
