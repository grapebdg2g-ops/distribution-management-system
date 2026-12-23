import { NextResponse, type NextRequest } from "next/server";
import { hsts, newNonce, pagePolicy } from "./server/http/security-headers";

/**
 * Every page answer gets its Content-Security-Policy and HSTS here (src/server/http/security-headers.ts).
 * Optimistic route guard: pages without a session cookie go to /login.
 * The real session validation happens server-side in layouts and API handlers.
 */
export function proxy(request: NextRequest) {
  const policy = pagePolicy(newNonce());
  const { pathname, search } = request.nextUrl;
  let response: NextResponse;
  if (!request.cookies.has("dms_session") && pathname !== "/login" && !pathname.startsWith("/login/")) {
    const url = new URL("/login", request.url);
    if (pathname !== "/") url.searchParams.set("next", pathname + search);
    response = NextResponse.redirect(url);
  } else {
    // Next.js reads the nonce from the request's policy and puts it on its own scripts.
    const headers = new Headers(request.headers);
    headers.set("Content-Security-Policy", policy);
    response = NextResponse.next({ request: { headers } });
  }
  response.headers.set("Content-Security-Policy", policy);
  const https = hsts();
  if (https) response.headers.set("Strict-Transport-Security", https);
  return response;
}

export const config = {
  // Everything except API routes (they return 401 JSON; their policy is in next.config.ts), Next internals and static files.
  matcher: ["/((?!api/|_next/static|_next/image|favicon.ico$).*)"],
};
