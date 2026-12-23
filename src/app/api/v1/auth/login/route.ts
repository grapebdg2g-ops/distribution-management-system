import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { login } from "@/server/auth/service";
import { CSRF_COOKIE, SESSION_COOKIE, cookieOptions } from "@/server/auth/session";
import { assertSameOrigin, errorResponse, requestMeta } from "@/server/http/handler";
import { readLimited } from "@/server/http/upload";
import { loginSchema } from "@/lib/validation/auth";

/** Open to everybody, so it accepts very little. */
async function readSignIn(req: NextRequest): Promise<unknown> {
  const text = await (await readLimited(req, 16 * 1024)).text();
  try { return JSON.parse(text); } catch { return {}; }
}

export async function POST(req: NextRequest) {
  const meta = requestMeta(req);
  try {
    assertSameOrigin(req);
    const input = loginSchema.parse(await readSignIn(req));
    const s = await login(prisma, input, meta);
    const res = NextResponse.json({ data: { mustChangePassword: s.user.mustChangePassword } });
    res.cookies.set(SESSION_COOKIE, s.token, cookieOptions(s.expiresAt));
    // CSRF token readable by our own JS (double-submit); bound to the session server-side.
    res.cookies.set(CSRF_COOKIE, s.csrfToken, { ...cookieOptions(s.expiresAt), httpOnly: false });
    return res;
  } catch (err) {
    return errorResponse(err, meta.requestId);
  }
}
