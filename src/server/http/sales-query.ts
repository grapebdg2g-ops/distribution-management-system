import { z } from "zod";
import { listQuery } from "./handler";

export const saleListQuery = listQuery.extend({
  status: z.string().max(20).optional(), channel: z.string().max(20).optional(), customerId: z.string().max(40).optional(),
  salesRepId: z.string().max(40).optional(), paymentStatus: z.string().max(20).optional(), deliveryStatus: z.string().max(20).optional(),
  from: z.string().max(10).optional(), to: z.string().max(10).optional(),
});
