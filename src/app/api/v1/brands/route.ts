import { z } from "zod";
import { handler } from "@/server/http/handler";
import { createBrand, listBrands } from "@/server/modules/catalog/service";

export const GET = handler({ permission: ["products", "VIEW"] }, async () => listBrands());

export const POST = handler({ permission: ["products", "CREATE"], body: z.unknown() }, async ({ auth, body, meta }) => createBrand(auth, body, meta));
