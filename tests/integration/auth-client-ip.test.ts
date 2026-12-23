/**
 * OD-17 (a′), 22-12-2026: through the real login route, a client-sent X-Forwarded-For value no longer chooses the
 * address that the login rate limit counts and login history records (src/server/http/client-ip.ts).
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { POST } from "@/app/api/v1/auth/login/route";
import { req } from "../http";
import { freshDb } from "../helpers";

const login = (xff: string, username = "nobody-od17") =>
  POST(req("/api/v1/auth/login", { method: "POST", body: { username, password: "wrong-password-1" }, headers: { "x-forwarded-for": xff } }));

beforeAll(async () => {
  await freshDb();
});
afterEach(() => {
  delete process.env.TRUSTED_PROXY_HOPS;
});

describe("login client address (OD-17 a′)", () => {
  it("one trusted proxy: the forged left entry is ignored; history and rate limit use the proxy's entry", async () => {
    const r = await login("1.2.3.4, 203.0.113.7");
    expect(r.status).toBe(401);
    const h = await prisma.loginHistory.findFirstOrThrow({ where: { username: "nobody-od17" }, orderBy: { createdAt: "desc" } });
    expect(h.ip).toBe("203.0.113.7");
    expect(await prisma.rateLimit.count({ where: { key: "login:ip:203.0.113.7" } })).toBe(1);
    expect(await prisma.rateLimit.count({ where: { key: "login:ip:1.2.3.4" } })).toBe(0);
  });

  it("changing the forged value does not escape the per-address limit", async () => {
    // 30 attempts per 15 minutes per address: each with a different forged left entry, same real client.
    for (let i = 0; i < 29; i++) expect((await login(`10.0.${i}.1, 198.51.100.9`, `od17-user-${i}`)).status).toBe(401);
    expect((await login("10.9.9.9, 198.51.100.9", "od17-user-x")).status).toBe(401); // 30th
    expect((await login("10.8.8.8, 198.51.100.9", "od17-user-y")).status).toBe(429); // 31st refused
  });

  it("two trusted proxies (TRUSTED_PROXY_HOPS=2): the entry two from the right", async () => {
    process.env.TRUSTED_PROXY_HOPS = "2";
    await login("1.2.3.4, 203.0.113.50, 198.51.100.2", "nobody-od17-two");
    const h = await prisma.loginHistory.findFirstOrThrow({ where: { username: "nobody-od17-two" } });
    expect(h.ip).toBe("203.0.113.50");
  });

  it("a wrong TRUSTED_PROXY_HOPS refuses the request instead of guessing", async () => {
    process.env.TRUSTED_PROXY_HOPS = "0";
    // Thrown before any work (Next.js answers 500); nothing is recorded.
    await expect(login("203.0.113.7", "nobody-od17-bad")).rejects.toThrow(/TRUSTED_PROXY_HOPS/);
    expect(await prisma.loginHistory.count({ where: { username: "nobody-od17-bad" } })).toBe(0);
  });
});
