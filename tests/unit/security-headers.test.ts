import { describe, expect, it } from "vitest";
import { hsts, newNonce, pagePolicy } from "@/server/http/security-headers";

describe("pagePolicy", () => {
  it("allows only marked scripts and the application's own files; inline is allowed for style attributes only (OD-44)", () => {
    const p = Object.fromEntries(pagePolicy("N", false).split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1).join(" ")]));
    expect(p["default-src"]).toBe("'none'");
    expect(p["script-src"]).toBe("'self' 'nonce-N' 'strict-dynamic'");
    expect(p["style-src"]).toBe("'self' 'nonce-N'");
    expect(Object.entries(p).filter(([, v]) => v.includes("unsafe"))).toEqual([["style-src-attr", "'unsafe-inline'"]]);
    expect(pagePolicy("N", false)).not.toMatch(/https?:|\*|data:|blob:|ws:/);
  });
  it("makes a new nonce of 144 random bits every time", () => {
    const all = Array.from({ length: 500 }, newNonce);
    expect(new Set(all).size).toBe(500);
    for (const n of all) expect(n).toMatch(/^[A-Za-z0-9+/]{24}$/);
  });
});

describe("hsts", () => {
  const prod = (v?: string) => hsts({ NODE_ENV: "production", HSTS_MAX_AGE: v });
  it("is one day in production until HSTS_MAX_AGE says otherwise; a wrong value keeps one day", () => {
    expect([prod(), prod(""), prod("31536000"), prod(" 0 ")]).toEqual(["max-age=86400", "max-age=86400", "max-age=31536000", "max-age=0"]);
    for (const v of ["1 year", "-1", "1e9", "31536000; includeSubDomains"]) expect(prod(v)).toBe("max-age=86400");
  });
  it("is not sent outside production", () => {
    expect(hsts({ NODE_ENV: "development", HSTS_MAX_AGE: "31536000" })).toBeNull();
    expect(hsts({ NODE_ENV: "test" })).toBeNull();
  });
});
