import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z, ZodError, type ZodType } from "zod";
import { prisma } from "../db";
import { AppError } from "../errors";
import { clientIp, trustedProxyHops } from "./client-ip";
import { loggable } from "../log";
import { readLimited } from "./upload";
import { CSRF_HEADER, SESSION_COOKIE, can, safeEqual, validateSession, type AuthContext } from "../auth/session";
import type { Action, Module } from "@/lib/permissions";
import { SELF_SERVICE_DENIED, SELF_SERVICE_OPEN_MODULES } from "../modules/sr/scope";

export interface RequestMeta {
  ip: string;
  userAgent: string | null;
  requestId: string;
}

export interface HandlerCtx<B, Q> {
  req: NextRequest;
  auth: AuthContext;
  body: B;
  query: Q;
  params: Record<string, string>;
  meta: RequestMeta;
}

interface Options<B, Q> {
  /** Required permission. Omit only for routes any signed-in user may call (e.g. own profile). */
  permission?: [Module, Action];
  body?: ZodType<B>;
  query?: ZodType<Q>;
  /** Money-moving / posting endpoints: require an Idempotency-Key header and replay duplicates. */
  idempotent?: boolean;
  /** Allowed while the user must still change their password. */
  allowDuringPasswordChange?: boolean;
  /**
   * Phase 5 (P5-Q5): the route is available to SR self-service accounts and applies the rep scope itself
   * (or returns only the caller's own data). Every other route refuses those accounts (default deny), except
   * routes of modules that hold no customer or rep data (SELF_SERVICE_OPEN_MODULES).
   */
  selfService?: boolean;
}

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function requestMeta(req: NextRequest): RequestMeta {
  // OD-17 (a′): from the right of X-Forwarded-For, past the trusted proxies (src/server/http/client-ip.ts).
  const ip = clientIp(req.headers.get("x-forwarded-for"), trustedProxyHops());
  return { ip, userAgent: req.headers.get("user-agent"), requestId: randomUUID() };
}

/** Reject cross-site state-changing requests (defence in depth beside SameSite + CSRF token). */
export function assertSameOrigin(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (!origin) return; // non-browser clients / same-origin navigations without Origin
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new AppError("CSRF_FAILED", "Invalid request origin");
  }
  const allowed = new Set([host]);
  if (process.env.APP_URL) allowed.add(new URL(process.env.APP_URL).host);
  if (!allowed.has(originHost)) throw new AppError("CSRF_FAILED", "Cross-site request rejected");
}


/** Translate DB-level integrity errors (our triggers) and Prisma errors into API errors. */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof ZodError) {
    return new AppError("VALIDATION_ERROR", err.issues[0]?.message ?? "Invalid input", { fieldErrors: z.flattenError(err).fieldErrors, issues: err.issues });
  }
  const e = err as { code?: string; message?: string; meta?: { target?: unknown; modelName?: string; driverAdapterError?: { cause?: { constraint?: { fields?: string[] } } } } };
  const msg = e?.message ?? "";
  if (msg.includes("DMS_UNBALANCED_JOURNAL") || msg.includes("DMS_JOURNAL_HEADER_MISMATCH")) return new AppError("UNBALANCED_JOURNAL", "Journal entry is not balanced");
  if (/DMS_FY_CLOSED(?!_FINAL)/.test(msg) || msg.includes("DMS_DATE_OUTSIDE_FY")) return new AppError("PERIOD_CLOSED", "The date is outside an open financial year");
  const locked = /DMS_PERIOD_LOCKED: ([^\n"]+)/.exec(msg);
  if (locked) return new AppError("PERIOD_CLOSED", locked[1].trim(), { code: "PERIOD_LOCKED" });
  if (msg.includes("DMS_IMMUTABLE")) return new AppError("CONFLICT", "Posted records cannot be changed or deleted. Use a reversal.");
  // Phase 5 Step 6b (P2): the employee guard's exit-date rule (normally caught by the services first, e.g. a race).
  const exitDate = /DMS_EMPLOYEE_EXIT_DATE_REQUIRED: ([^\n"`]+)/.exec(msg);
  if (exitDate) return new AppError("BUSINESS_RULE", exitDate[1].trim().replace(/^./, (c) => c.toUpperCase()));
  // Phase 5 Step 6c: the salary guards' rules (normally caught by the services first). Their texts name no amount or
  // employee. A dedicated pattern that stops before Prisma's closing backtick; the shared pattern below is unchanged.
  const salary = /DMS_(SALARY_(?:INVALID|STALE|MAKER|OWN_LINE|MONTH_OPEN|SHEET_PAID|STRUCTURE_LOCKED|STRUCTURE_EXIT_DATE_REQUIRED|OVERPAID|OWN_PAYMENT|RECORDER)): ([^\n"`]+)/.exec(msg);
  if (salary) {
    const text = salary[2].trim().replace(/^./, (c) => c.toUpperCase());
    if (/^SALARY_(?:MAKER|OWN_LINE|OWN_PAYMENT|RECORDER)$/.test(salary[1])) return new AppError("FORBIDDEN", text, { code: salary[1] });
    return new AppError("BUSINESS_RULE", text, { code: salary[1] });
  }
  const targetImmutable = /DMS_TARGET_IMMUTABLE: ([^\n"]+)/.exec(msg);
  if (targetImmutable) return new AppError("CONFLICT", targetImmutable[1].trim().replace(/^./, (c) => c.toUpperCase()));
  // Phase 3 sales rules (walk-in, below-cost, returns...) and Phase 4 accounting rules carry user-facing text:
  // show it. Other DMS_ errors (integrity alarms, whose text names internal ids) stay INTERNAL, so they are logged.
  const dbRule = /DMS_(?:SALE_INVALID|WALKIN|BELOW_COST|CREDIT_OVERRIDE|RETURN_INVALID|RETURN_EXCEEDS|ALLOCATION_INVALID|ACCOUNT_RESTRICTED|ACCOUNT_PROTECTED|ACCOUNT_INVALID|CATEGORY_INVALID|APPROVAL_REQUIRED|ADMIN_ONLY|FY_CLOSED_FINAL|FY_PROTECTED|ROLE_PROTECTED|LOCK_BLOCKED|CLOSE_INCOMPLETE|SR_INVALID|COMMISSION_ORDER|COMMISSION_STALE|COMMISSION_USED_PERIOD|COMMISSION_OVERLAP|TARGET_FROZEN|TARGET_REP_INACTIVE|TARGET_INVALID|ATTACHMENT|FORBIDDEN): ([^\n"]+)/.exec(msg);
  if (dbRule) {
    const text = dbRule[1].trim().replace(/^./, (c) => c.toUpperCase());
    if (/DMS_(?:ADMIN_ONLY|ROLE_PROTECTED|FORBIDDEN)/.test(msg)) return new AppError("FORBIDDEN", text);
    return new AppError("BUSINESS_RULE", text);
  }
  if (msg.includes("fy_no_overlap")) return new AppError("CONFLICT", "Financial years cannot overlap");
  if (e?.code === "P2002") {
    const fields = (e.meta?.target as string[] | undefined) ?? e.meta?.driverAdapterError?.cause?.constraint?.fields ?? [];
    return new AppError("DUPLICATE", `A record with the same ${fields.join(", ") || "value"} already exists`, { fields });
  }
  if (e?.code === "P2025") return new AppError("NOT_FOUND", "Record not found");
  if (e?.code === "P2003") return new AppError("CONFLICT", "This record is referenced by other records and cannot be removed");
  return new AppError("INTERNAL", "An unexpected error occurred");
}

export function errorResponse(err: unknown, requestId?: string) {
  const appErr = toAppError(err);
  if (appErr.code === "INTERNAL") console.error(`[api] ${requestId ?? ""}`, loggable(err));
  return NextResponse.json(
    { error: { code: appErr.code, message: appErr.message, details: appErr.details ?? null, requestId } },
    { status: appErr.status },
  );
}

/** The largest documents (hundreds of lines) need a small part of this. */
const MAX_JSON_BYTES = 2 * 1024 * 1024;

async function readBody(req: NextRequest): Promise<unknown> {
  const text = await (await readLimited(req, MAX_JSON_BYTES)).text();
  if (!text) return {};
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new AppError("VALIDATION_ERROR", "Request body must be valid JSON");
  }
  if (text.includes("\\u0000")) JSON.parse(text, (_key, value) => { if (typeof value === "string") refuseNul(value); });
  return body;
}

/** PostgreSQL text cannot hold the NUL character: refuse it as bad input before it reaches a query. */
function refuseNul(...values: string[]) {
  if (values.some((v) => v.includes("\0"))) throw new AppError("VALIDATION_ERROR", "The request contains a character that cannot be stored");
}

/** A filter value the database cannot compare with (an unknown status, a day that does not exist). On a read this is bad input. */
function isBadFilter(err: unknown): boolean {
  const e = err as { name?: string; message?: string } | null, msg = e?.message ?? "";
  return (e?.name === "PrismaClientValidationError" && msg.includes("Invalid value for argument"))
    || /^Invalid (?:ISO date|time value)/.test(msg) || /Raw query failed\. Code: `(?:22007|22008|22P02)`/.test(msg); // PostgreSQL: not a date, no such date, not a number
}

type RouteContext = { params: Promise<Record<string, string>> };

/** Wrap a route handler with authentication, CSRF, permission, validation, idempotency and error mapping. */
export function handler<B = undefined, Q = undefined>(
  opts: Options<B, Q>,
  fn: (ctx: HandlerCtx<B, Q>) => Promise<unknown>,
) {
  return async (req: NextRequest, routeCtx?: RouteContext): Promise<Response> => {
    const meta = requestMeta(req);
    try {
      const unsafe = UNSAFE.has(req.method);
      if (unsafe) assertSameOrigin(req);

      const auth = await validateSession(prisma, req.cookies.get(SESSION_COOKIE)?.value);
      if (!auth) throw new AppError("UNAUTHENTICATED", "Please sign in");

      if (unsafe) {
        const header = req.headers.get(CSRF_HEADER) ?? "";
        if (!header || !safeEqual(header, auth.csrfToken)) throw new AppError("CSRF_FAILED", "Security token missing or invalid. Reload the page and try again.");
      }
      if (auth.user.mustChangePassword && !opts.allowDuringPasswordChange) {
        throw new AppError("PASSWORD_CHANGE_REQUIRED", "You must change your password first");
      }
      if (opts.permission && !can(auth, opts.permission[0], opts.permission[1])) {
        throw new AppError("FORBIDDEN", "You do not have permission to perform this action");
      }
      if (auth.selfServiceRepId && !opts.selfService && !(opts.permission && SELF_SERVICE_OPEN_MODULES.has(opts.permission[0]))) {
        throw new AppError("FORBIDDEN", SELF_SERVICE_DENIED);
      }

      const params = (await routeCtx?.params) ?? {}; // Next.js gives undefined for a route without a dynamic part
      const rawQuery = Object.fromEntries(req.nextUrl.searchParams.entries());
      refuseNul(...Object.values(params), ...Object.values(rawQuery));
      const query = (opts.query ? opts.query.parse(rawQuery) : undefined) as Q;
      const body = (opts.body ? opts.body.parse(await readBody(req)) : undefined) as B;

      const run = async () => {
        const result = await fn({ req, auth, body, query, params, meta });
        if (result instanceof Response) return result;
        return NextResponse.json({ data: result ?? null });
      };

      if (!opts.idempotent) return await run();

      const key = req.headers.get("idempotency-key");
      if (!key || key.length < 8 || key.length > 100) throw new AppError("VALIDATION_ERROR", "Idempotency-Key header is required");
      const scoped = `${auth.user.id}:${key}`;
      try {
        await prisma.idempotencyKey.create({ data: { key: scoped, userId: auth.user.id, route: req.nextUrl.pathname } });
      } catch {
        const prev = await prisma.idempotencyKey.findUnique({ where: { key: scoped } });
        return NextResponse.json({ data: { id: prev?.responseRef ?? null }, replayed: true }, { status: 200 });
      }
      try {
        const res = await run();
        const clone = res.clone();
        const json = (await clone.json().catch(() => null)) as { data?: { id?: string } } | null;
        await prisma.idempotencyKey.update({ where: { key: scoped }, data: { responseRef: json?.data?.id ?? null } });
        return res;
      } catch (err) {
        await prisma.idempotencyKey.delete({ where: { key: scoped } }).catch(() => undefined);
        throw err;
      }
    } catch (err) {
      return errorResponse(req.method === "GET" && isBadFilter(err) ? new AppError("VALIDATION_ERROR", "Check the filter values") : err, meta.requestId);
    }
  };
}

/** Common list query: ?page&pageSize&search&sort&dir */
export const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  search: z.string().trim().max(100).optional(),
  sort: z.string().max(50).optional(),
  dir: z.enum(["asc", "desc"]).default("desc"),
});
export type ListQuery = z.infer<typeof listQuery>;

export function paged<T>(rows: T[], total: number, q: { page: number; pageSize: number }) {
  return { rows, total, page: q.page, pageSize: q.pageSize, pageCount: Math.max(1, Math.ceil(total / q.pageSize)) };
}
