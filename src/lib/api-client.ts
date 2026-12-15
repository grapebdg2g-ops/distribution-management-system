"use client";
/**
 * Browser-side API client: sends the CSRF token, parses the error envelope,
 * and generates Idempotency-Keys for money-moving calls.
 */
export class ApiError extends Error {
  constructor(public code: string, message: string, public status: number, public fieldErrors: Record<string, string[]> = {}, public details: Record<string, unknown> | null = null) {
    super(message);
  }
}

function csrf(): string {
  const m = document.cookie.match(/(?:^|;\s*)dms_csrf=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : "";
}

export async function api<T = unknown>(
  path: string,
  opts: { method?: string; body?: unknown; form?: FormData; idempotent?: boolean } = {},
): Promise<T> {
  const method = opts.method ?? (opts.body || opts.form ? "POST" : "GET");
  const headers: Record<string, string> = {};
  if (method !== "GET") headers["x-csrf-token"] = csrf();
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.idempotent) headers["idempotency-key"] = crypto.randomUUID();
  const res = await fetch(path, {
    method,
    headers,
    body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    credentials: "same-origin",
  });
  if (res.status === 401 && !path.includes("/auth/login")) {
    // Full reload on purpose: clears all client state after the session ended.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
    throw new ApiError("UNAUTHENTICATED", "Session expired", 401);
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const e = json?.error ?? {};
    throw new ApiError(e.code ?? "INTERNAL", e.message ?? `Request failed (${res.status})`, res.status, e.details?.fieldErrors ?? {}, e.details ?? null);
  }
  return json?.data as T;
}

export function hasPerm(perms: string[], key: string) {
  return perms.includes("*") || perms.includes(key);
}
