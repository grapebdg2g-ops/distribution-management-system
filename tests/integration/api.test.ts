import { beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { handler } from "@/server/http/handler";
import { POST as loginRoute } from "@/app/api/v1/auth/login/route";
import { POST as logoutRoute } from "@/app/api/v1/auth/logout/route";
import { GET as meRoute } from "@/app/api/v1/auth/me/route";
import { POST as changePwRoute } from "@/app/api/v1/auth/change-password/route";
import { GET as usersGet, POST as usersPost } from "@/app/api/v1/users/route";
import { PATCH as userPatch } from "@/app/api/v1/users/[id]/route";
import { GET as dashboardGet } from "@/app/api/v1/dashboard/route";
import { PATCH as settingsPatch } from "@/app/api/v1/settings/system/route";
import { GET as healthGet } from "@/app/api/v1/health/route";
import { ADMIN_PASSWORD, freshDb, superAdmin, userWithRole } from "../helpers";

const BASE = "http://localhost:3000";

function req(path: string, o: { method?: string; body?: unknown; token?: string; csrf?: string; origin?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { host: "localhost:3000", "content-type": "application/json", ...(o.headers ?? {}) };
  if (o.token) headers.cookie = `dms_session=${o.token}`;
  if (o.csrf) headers["x-csrf-token"] = o.csrf;
  if (o.origin) headers.origin = o.origin;
  return new NextRequest(`${BASE}${path}`, { method: o.method ?? "GET", headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
const ctx = (params: Record<string, string> = {}) => ({ params: Promise.resolve(params) });

beforeAll(async () => {
  await freshDb();
});

describe("HTTP layer", () => {
  it("health check reports database status", async () => {
    expect(await (await healthGet()).json()).toEqual({ status: "ok" });
  });

  it("login sets an HttpOnly session cookie and a CSRF cookie", async () => {
    const res = await loginRoute(req("/api/v1/auth/login", { method: "POST", body: { username: "superadmin", password: ADMIN_PASSWORD }, origin: BASE }));
    expect(res.status).toBe(200);
    expect((await res.json()).data.mustChangePassword).toBe(true);
    const cookies = res.headers.getSetCookie();
    expect(cookies.find((c) => c.startsWith("dms_session="))).toMatch(/HttpOnly/i);
    expect(cookies.find((c) => c.startsWith("dms_session="))).toMatch(/SameSite=lax/i);
    expect(cookies.find((c) => c.startsWith("dms_csrf="))).not.toMatch(/HttpOnly/i);
  });

  it("rejects login from a foreign origin", async () => {
    const res = await loginRoute(req("/api/v1/auth/login", { method: "POST", body: { username: "superadmin", password: ADMIN_PASSWORD }, origin: "https://evil.example" }));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("CSRF_FAILED");
  });

  it("returns a consistent error envelope for bad credentials and bad input", async () => {
    const bad = await loginRoute(req("/api/v1/auth/login", { method: "POST", body: { username: "superadmin", password: "nope-nope-1" } }));
    expect(bad.status).toBe(401);
    expect(await bad.json()).toMatchObject({ error: { code: "INVALID_CREDENTIALS", message: expect.any(String), requestId: expect.any(String) } });
    const invalid = await loginRoute(req("/api/v1/auth/login", { method: "POST", body: { username: "" } }));
    expect(invalid.status).toBe(422);
  });

  it("requires authentication", async () => {
    const res = await usersGet(req("/api/v1/users"), ctx());
    expect(res.status).toBe(401);
  });

  it("blocks everything except password change while a change is required", async () => {
    const u = await userWithRole("ADMIN", { mustChangePassword: true, password: "Initial12345" });
    expect((await usersGet(req("/api/v1/users", { token: u.token }), ctx())).status).toBe(403);
    expect((await meRoute(req("/api/v1/auth/me", { token: u.token }), ctx())).status).toBe(200);
    const ok = await changePwRoute(req("/api/v1/auth/change-password", { method: "POST", token: u.token, csrf: u.csrf, body: { currentPassword: "Initial12345", newPassword: "Changed12345", confirmPassword: "Changed12345" } }), ctx());
    expect(ok.status).toBe(200);
    expect((await usersGet(req("/api/v1/users", { token: u.token }), ctx())).status).toBe(200);
  });

  it("requires a valid CSRF token on state-changing requests", async () => {
    const sa = await superAdmin();
    const body = { values: { "notify.lowStock": false } };
    expect((await settingsPatch(req("/api/v1/settings/system", { method: "PATCH", token: sa.token, body }), ctx())).status).toBe(403);
    expect((await settingsPatch(req("/api/v1/settings/system", { method: "PATCH", token: sa.token, csrf: "forged", body }), ctx())).status).toBe(403);
    expect((await settingsPatch(req("/api/v1/settings/system", { method: "PATCH", token: sa.token, csrf: sa.csrf, origin: "https://evil.example", body }), ctx())).status).toBe(403);
    expect((await settingsPatch(req("/api/v1/settings/system", { method: "PATCH", token: sa.token, csrf: sa.csrf, origin: BASE, body }), ctx())).status).toBe(200);
  });

  it("enforces permissions on every route", async () => {
    const rep = await userWithRole("SALES_REPRESENTATIVE");
    expect((await usersGet(req("/api/v1/users", { token: rep.token }), ctx())).status).toBe(403);
    expect((await dashboardGet(req("/api/v1/dashboard", { token: rep.token }), ctx())).status).toBe(200);
    const res = await usersPost(req("/api/v1/users", { method: "POST", token: rep.token, csrf: rep.csrf, body: {} }), ctx());
    expect(res.status).toBe(403);
  });

  it("creates and updates users through the API with validation errors per field", async () => {
    const sa = await superAdmin();
    const role = await prisma.role.findUniqueOrThrow({ where: { code: "ACCOUNTANT" } });
    const invalid = await usersPost(req("/api/v1/users", { method: "POST", token: sa.token, csrf: sa.csrf, body: { username: "a", fullName: "", roleId: role.id, password: "x" } }), ctx());
    expect(invalid.status).toBe(422);
    expect((await invalid.json()).error.details.fieldErrors).toHaveProperty("username");

    const created = await usersPost(req("/api/v1/users", { method: "POST", token: sa.token, csrf: sa.csrf, body: { username: "api.user", fullName: "Api User", roleId: role.id, password: "Password1234" } }), ctx());
    expect(created.status).toBe(200);
    const { data } = await created.json();
    const dup = await usersPost(req("/api/v1/users", { method: "POST", token: sa.token, csrf: sa.csrf, body: { username: "api.user", fullName: "Api User", roleId: role.id, password: "Password1234" } }), ctx());
    expect(dup.status).toBe(409);
    const patched = await userPatch(req(`/api/v1/users/${data.id}`, { method: "PATCH", token: sa.token, csrf: sa.csrf, body: { fullName: "Renamed User" } }), ctx({ id: data.id }));
    expect((await patched.json()).data.fullName).toBe("Renamed User");

    const list = await (await usersGet(req("/api/v1/users?search=renamed&page=1&pageSize=10", { token: sa.token }), ctx())).json();
    expect(list.data.total).toBe(1);
    expect(list.data.rows[0].username).toBe("api.user");
    expect(list.data.rows[0]).not.toHaveProperty("passwordHash");
  });

  it("idempotent endpoints replay duplicates instead of repeating the action", async () => {
    const sa = await superAdmin();
    let calls = 0;
    const route = handler({ idempotent: true }, async () => ({ id: `doc-${++calls}` }));
    const send = (key?: string) => route(req("/api/v1/test", { method: "POST", token: sa.token, csrf: sa.csrf, headers: key ? { "idempotency-key": key } : {} }));
    expect((await send()).status).toBe(422); // key required
    const first = await (await send("payment-key-123")).json();
    const second = await (await send("payment-key-123")).json();
    expect(first.data.id).toBe("doc-1");
    expect(second).toEqual({ data: { id: "doc-1" }, replayed: true });
    expect(calls).toBe(1);
  });

  it("logout revokes the session", async () => {
    const u = await userWithRole("MANAGER");
    const res = await logoutRoute(req("/api/v1/auth/logout", { method: "POST", token: u.token, csrf: u.csrf }), ctx());
    expect(res.status).toBe(200);
    expect((await meRoute(req("/api/v1/auth/me", { token: u.token }), ctx())).status).toBe(401);
  });
});
