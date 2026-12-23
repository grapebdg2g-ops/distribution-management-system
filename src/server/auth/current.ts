import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "../db";
import { SESSION_COOKIE, can, validateSession, type AuthContext } from "./session";
import type { Action, Module } from "@/lib/permissions";
import { SELF_SERVICE_OPEN_MODULES } from "../modules/sr/scope";

/** Current session for Server Components (deduplicated per request). */
export const getAuth = cache(async (): Promise<AuthContext | null> => {
  const store = await cookies();
  return validateSession(prisma, store.get(SESSION_COOKIE)?.value);
});

/** For pages: redirect to login / forced password change as needed. */
export async function requireAuth(opts: { allowPasswordChange?: boolean } = {}): Promise<AuthContext> {
  const auth = await getAuth();
  if (!auth) redirect("/login");
  if (auth.user.mustChangePassword && !opts.allowPasswordChange) redirect("/change-password");
  return auth;
}

/**
 * For pages: returns auth plus whether the permission is held (pages render an Access Denied state).
 * SR self-service accounts (P5-Q5) are refused unless the page opts in with `selfService` and scopes its data,
 * or its module holds no customer or rep data.
 */
export async function pageAccess(module: Module, action: Action = "VIEW", opts: { selfService?: boolean } = {}) {
  const auth = await requireAuth();
  const scopedOut = !!auth.selfServiceRepId && !opts.selfService && !SELF_SERVICE_OPEN_MODULES.has(module);
  return { auth, allowed: can(auth, module, action) && !scopedOut };
}

/** Serializable permission list for client components. */
export function clientPermissions(auth: AuthContext): string[] {
  return auth.isSuperAdmin ? ["*"] : [...auth.permissions];
}
