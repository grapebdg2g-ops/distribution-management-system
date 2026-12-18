import { z } from "zod";
import { handler, listQuery } from "@/server/http/handler";
import { allCustomers } from "@/server/modules/customers/service";
import { csvResponse } from "@/server/http/csv";

const q = listQuery.extend({ status: z.string().optional(), type: z.string().optional(), area: z.string().max(100).optional(), areaId: z.string().max(40).optional(), repId: z.string().max(40).optional() });

export const GET = handler({ permission: ["customers", "EXPORT"], query: q }, async ({ query }) => {
  const rows = await allCustomers(query);
  return csvResponse("customers.csv", [
    ["Code", "Name", "Business", "Mobile", "Email", "Area", "Type", "Price tier", "Credit limit", "Balance", "Status"],
    ...rows.map((c) => [c.code, c.name, c.businessName ?? "", c.mobile, c.email ?? "", c.area ?? "", c.type, c.defaultTier, c.creditLimit.toString(), c.balance, c.status]),
  ]);
});
