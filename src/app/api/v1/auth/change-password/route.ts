import { prisma } from "@/server/db";
import { changeOwnPassword } from "@/server/auth/service";
import { handler } from "@/server/http/handler";
import { changePasswordSchema } from "@/lib/validation/auth";

export const POST = handler({ allowDuringPasswordChange: true, selfService: true, body: changePasswordSchema }, async ({ auth, body, meta }) => {
  await changeOwnPassword(prisma, auth, body, meta);
  return { ok: true };
});
