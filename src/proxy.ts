import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic route guard: pages without a session cookie go to /login.
 * The real session validation happens server-side in layouts and API handlers.
 */
export function proxy(request: NextRequest) {
  const hasSession = request.cookies.has("dms_session");
  const { pathname, search } = request.nextUrl;
  if (!hasSession) {
    const url = new URL("/login", request.url);
    if (pathname !== "/") url.searchParams.set("next", pathname + search);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  // Everything except the login page, API routes (they return 401 JSON), Next internals and static files.
  matcher: ["/((?!login|api|_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|svg|webp|ico)$).*)"],
};
