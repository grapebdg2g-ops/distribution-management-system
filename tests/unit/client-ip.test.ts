import { describe, expect, it } from "vitest";
import { clientIp, trustedProxyHops } from "@/server/http/client-ip";

/** OD-17 (a′): the client address is taken from the right of X-Forwarded-For, past the trusted proxies. */
describe("client address (OD-17 a′)", () => {
  it("one proxy (default): a client-sent value on the left is ignored", () => {
    expect(clientIp("203.0.113.7", 1)).toBe("203.0.113.7"); // proxy appended the client; nothing forged
    expect(clientIp("1.2.3.4, 203.0.113.7", 1)).toBe("203.0.113.7"); // "1.2.3.4" was sent by the client
    expect(clientIp(" 9.9.9.9 ,  8.8.8.8 ,203.0.113.7 ", 1)).toBe("203.0.113.7");
  });

  it("two proxies (e.g. a CDN in front of Nginx): the entry two from the right", () => {
    expect(clientIp("1.2.3.4, 203.0.113.7, 198.51.100.2", 2)).toBe("203.0.113.7");
  });

  it("fewer entries than proxies: the leftmost, the farthest address seen", () => {
    expect(clientIp("203.0.113.7", 3)).toBe("203.0.113.7");
  });

  it("no header (no request through Next.js or a proxy): local", () => {
    expect(clientIp(null, 1)).toBe("local");
    expect(clientIp(" , ", 1)).toBe("local");
  });

  it("an overlong value is cut to 64 characters", () => {
    expect(clientIp(`1.1.1.1, ${"a".repeat(100)}`, 1)).toHaveLength(64);
  });

  it("TRUSTED_PROXY_HOPS: default 1; whole numbers 1–10; anything else is refused", () => {
    expect(trustedProxyHops(undefined)).toBe(1);
    expect(trustedProxyHops(" ")).toBe(1);
    expect(trustedProxyHops("2")).toBe(2);
    expect(trustedProxyHops(" 10 ")).toBe(10);
    for (const bad of ["0", "11", "-1", "1.5", "two", "1e1x"]) expect(() => trustedProxyHops(bad), bad).toThrow(/TRUSTED_PROXY_HOPS/);
  });
});
