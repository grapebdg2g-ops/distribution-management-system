import { NextRequest } from "next/server";

/** Build a request for calling route handlers directly in integration tests. */
export function req(path: string, o: { method?: string; body?: unknown; token?: string; csrf?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { host: "localhost:3000", "content-type": "application/json", ...(o.headers ?? {}) };
  if (o.token) headers.cookie = `dms_session=${o.token}`;
  if (o.csrf) headers["x-csrf-token"] = o.csrf;
  return new NextRequest(`http://localhost:3000${path}`, { method: o.method ?? "GET", headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
export const ctx = (params: Record<string, string> = {}) => ({ params: Promise.resolve(params) });

/** Call a route as a signed-in user; returns status and parsed JSON. */
export async function call(route: (r: NextRequest, c: ReturnType<typeof ctx>) => Promise<Response>, path: string, who: { token: string; csrf: string }, o: { method?: string; body?: unknown; params?: Record<string, string>; idempotencyKey?: string } = {}) {
  const res = await route(req(path, { method: o.method, body: o.body, token: who.token, csrf: who.csrf, headers: o.idempotencyKey ? { "idempotency-key": o.idempotencyKey } : {} }), ctx(o.params));
  const text = await res.text();
  let json: { data?: unknown; error?: { code: string; message: string } } = {};
  try { json = JSON.parse(text); } catch { /* CSV */ }
  return { status: res.status, json, text };
}
