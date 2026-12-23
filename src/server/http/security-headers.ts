/**
 * Browser protection for pages (Phase 6 Step 3, H3, OD-44). Used by src/proxy.ts for every page answer.
 * Scripts: only those of the page itself, marked with a value (nonce) that is new for every answer, and what they load.
 * Styles: the application's own files; style *attributes* are allowed because charts and progress bars need them (OD-44).
 */
export function newNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
}

export function pagePolicy(nonce: string, dev = process.env.NODE_ENV === "development"): string {
  return [
    "default-src 'none'",
    // 'self' is for browsers that do not know 'strict-dynamic'. React's development build needs eval; production does not.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // `next dev` injects its styles without a nonce.
    dev ? "style-src 'self' 'unsafe-inline'" : `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self'",
    "font-src 'self'",
    `connect-src 'self'${dev ? " ws:" : ""}`,
    "manifest-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

const ONE_DAY = 86_400;

/**
 * HTTPS only, for so many seconds after each visit. One day to begin with; HSTS_MAX_AGE raises it to a year (31536000)
 * once HTTPS has proved itself, because a browser that has seen the header cannot be told to go back to HTTP.
 * Browsers ignore the header on plain HTTP, so a production build on http://localhost keeps working.
 */
export function hsts(env: Record<string, string | undefined> = process.env): string | null {
  if (env.NODE_ENV !== "production") return null;
  const raw = env.HSTS_MAX_AGE?.trim() ?? "";
  return `max-age=${/^\d{1,9}$/.test(raw) ? Number(raw) : ONE_DAY}`;
}
