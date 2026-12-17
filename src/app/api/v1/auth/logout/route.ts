import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { logout } from "@/server/auth/service";
import { CSRF_COOKIE, SESSION_COOKIE } from "@/server/auth/session";
import { handler } from "@/server/http/handler";

export const POST = handler({ allowDuringPasswordChange: true, selfService: true }, async ({ auth, meta }) => {
  await logout(prisma, auth, meta);
  const res = NextResponse.json({ data: { ok: true } });
  res.cookies.delete(SESSION_COOKIE);
  res.cookies.delete(CSRF_COOKIE);
  return res;
});
