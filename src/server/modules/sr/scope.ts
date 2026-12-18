import "server-only";
import type { Prisma, Db } from "../../db";
import { notFound } from "../../errors";
import { can, type AuthContext } from "../../auth/session";
import type { Action, Module } from "@/lib/permissions";

/**
 * SR self-service scoping (P5-Q5, plan M1). A user account linked to an SR/DSR (users.employeeId = the rep's
 * employee) is a self-service account: it sees only the customers currently assigned to its rep and their
 * orders, invoices, collections and dues, and nothing of other reps. Scoping is applied in the service layer;
 * the request handler and pageAccess refuse every route / page that has not opted in (default deny).
 * Users that are not linked to a rep keep their Phase 1–4 visibility unchanged.
 */
export type RepScope = { repId: string } | null;

export const scopeOf = (auth: AuthContext): RepScope => (auth.selfServiceRepId ? { repId: auth.selfServiceRepId } : null);

/** Modules a self-service account may use without scoping: they hold no customer or rep data. */
export const SELF_SERVICE_OPEN_MODULES = new Set<string>(["products"]);

export const SELF_SERVICE_DENIED = "This is not available to an SR/DSR self-service account.";

/**
 * Customers in scope: those whose active assignment is the rep. Combine with other filters through `AND: [...]`,
 * never by spreading, so a filter on the same relation narrows the scope instead of replacing it.
 */
export function customerScope(scope: RepScope): Prisma.CustomerWhereInput {
  return scope ? { assignments: { some: { repId: scope.repId, endedAt: null } } } : {};
}

/** Documents (orders, invoices, collections, returns) whose customer is in scope. */
export function docScope(scope: RepScope): { customer?: Prisma.CustomerWhereInput } {
  return scope ? { customer: customerScope(scope) } : {};
}

/** Refuse a customer outside the scope as "not found", so another rep's customer is not even confirmed to exist. */
export async function assertCustomerInScope(db: Db, scope: RepScope, customerId: string | null | undefined) {
  if (!scope) return;
  const ok = customerId ? await db.customerRepAssignment.findFirst({ where: { customerId, repId: scope.repId, endedAt: null }, select: { id: true } }) : null;
  if (!ok) throw notFound("Customer");
}

/**
 * For pages that a self-service account may open: an office action shows only for accounts outside the rep scope,
 * because its route refuses self-service accounts (no button that cannot work).
 */
export function officeCan(auth: AuthContext, module: Module, action: Action) {
  return !auth.selfServiceRepId && can(auth, module, action);
}
