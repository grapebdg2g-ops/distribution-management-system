/**
 * Owner decision OD-17 (a′), 22-12-2026: the client address for the login rate limit, login history and audit entries.
 *
 * Production runs behind an HTTPS reverse proxy (README, "Production"). Each trusted proxy appends the address of the
 * peer it received the request from to `X-Forwarded-For` (Nginx: `$proxy_add_x_forwarded_for`), so the client is the
 * entry `TRUSTED_PROXY_HOPS` places from the right; anything to its left was sent by the client and is ignored.
 *
 * Next.js (`next start`) fills `X-Forwarded-For` with the socket address only when the request has none, and keeps a
 * client-sent header unchanged; route handlers never see the socket. Without a proxy the address can therefore be
 * forged: exposing the application directly is not supported.
 */
export const DEFAULT_TRUSTED_PROXY_HOPS = 1;
const MAX_HOPS = 10;
const MAX_IP_LENGTH = 64;

/** `TRUSTED_PROXY_HOPS`: a whole number from 1 to 10, default 1. A wrong value stops the request rather than guess. */
export function trustedProxyHops(raw: string | undefined = process.env.TRUSTED_PROXY_HOPS): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_TRUSTED_PROXY_HOPS;
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < 1 || n > MAX_HOPS) {
    throw new Error(`TRUSTED_PROXY_HOPS must be a whole number from 1 to ${MAX_HOPS} (the reverse proxies in front of the application).`);
  }
  return n;
}

/** The client address from an `X-Forwarded-For` value: the entry `hops` places from the right ("local" if none). */
export function clientIp(forwardedFor: string | null, hops: number): string {
  const entries = (forwardedFor ?? "").split(",").map((e) => e.trim()).filter(Boolean);
  if (entries.length === 0) return "local";
  // Fewer entries than trusted proxies: the request did not pass all of them; the leftmost is the farthest seen.
  const ip = entries[Math.max(0, entries.length - hops)];
  return ip.slice(0, MAX_IP_LENGTH);
}
