import { handler } from "@/server/http/handler";

export const GET = handler({ allowDuringPasswordChange: true }, async ({ auth }) => ({
  user: auth.user,
  isSuperAdmin: auth.isSuperAdmin,
  permissions: auth.isSuperAdmin ? ["*"] : [...auth.permissions],
}));
