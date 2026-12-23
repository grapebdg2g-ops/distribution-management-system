import { handler } from "@/server/http/handler";

export const GET = handler({ allowDuringPasswordChange: true, selfService: true }, async ({ auth }) => ({
  user: auth.user,
  isSuperAdmin: auth.isSuperAdmin,
  permissions: auth.isSuperAdmin ? ["*"] : [...auth.permissions],
}));
