import { handler } from "@/server/http/handler";
import { moneyAccountOptions } from "@/server/modules/purchases/service";

export const GET = handler({ permission: ["purchases", "VIEW"] }, async () => moneyAccountOptions());
