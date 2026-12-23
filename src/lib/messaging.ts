/**
 * Phase 5 Step 7 messaging helpers shared by the server, the worker and the screens (docs/PHASE5_STEP7_PLAN.md §5).
 * Pure functions only: no database, no network, no secrets.
 */

export const MESSAGE_EVENTS = ["LOW_STOCK", "PAYMENT_RECEIVED", "DUE_REMINDER"] as const;
export type MessageEventName = (typeof MESSAGE_EVENTS)[number];
export type ChannelName = "SMS" | "EMAIL";

export const EVENT_LABELS: Record<MessageEventName, string> = {
  LOW_STOCK: "Low-stock alert (staff)",
  PAYMENT_RECEIVED: "Payment received (customer)",
  DUE_REMINDER: "Due reminder (customer)",
};

/** The placeholders each event's templates may use; any other {{name}} is refused. */
export const EVENT_PLACEHOLDERS: Record<MessageEventName, readonly string[]> = {
  LOW_STOCK: ["product_code", "product_name", "qty", "min_stock", "unit", "company"],
  PAYMENT_RECEIVED: ["customer_name", "receipt_no", "amount", "date", "due", "company"],
  DUE_REMINDER: ["customer_name", "due", "oldest_due_date", "overdue_days", "company"],
};

/** Sample values for the template preview (no real data). */
export const SAMPLE_VALUES: Record<MessageEventName, Record<string, string>> = {
  LOW_STOCK: { product_code: "P-0001", product_name: "Sample Product", qty: "4", min_stock: "10", unit: "pcs", company: "Your Company" },
  PAYMENT_RECEIVED: { customer_name: "Sample Customer", receipt_no: "MR-2627-000001", amount: "৳ 5,000.00", date: "01-01-2027", due: "৳ 12,500.00", company: "Your Company" },
  DUE_REMINDER: { customer_name: "Sample Customer", due: "৳ 12,500.00", oldest_due_date: "01-11-2026", overdue_days: "61", company: "Your Company" },
};

export const MAX_SUBJECT = 200;
export const MAX_SMS_BODY = 1000;
export const MAX_EMAIL_BODY = 2000;
export const MAX_ERROR = 300;

const TOKEN = /\{\{\s*([^{}]*?)\s*\}\}/g;

/** Names used in a template text (in order, repeated names kept once). */
export function placeholdersIn(text: string): string[] {
  const seen = new Set<string>();
  for (const m of text.matchAll(TOKEN)) seen.add(m[1]);
  return [...seen];
}

/** Problems with a template text for an event: unknown placeholders, stray braces. Empty when valid. */
export function templateProblems(event: MessageEventName, text: string): string[] {
  const allowed = EVENT_PLACEHOLDERS[event];
  const problems: string[] = [];
  const unknown = placeholdersIn(text).filter((n) => !allowed.includes(n));
  if (unknown.length) problems.push(`Unknown placeholder${unknown.length > 1 ? "s" : ""}: ${unknown.map((n) => `{{${n}}}`).join(", ")}. Allowed: ${allowed.map((n) => `{{${n}}}`).join(", ")}`);
  const rest = text.replace(TOKEN, "");
  if (rest.includes("{{") || rest.includes("}}")) problems.push("Unmatched {{ or }}");
  return problems;
}

/** Fills placeholders. A value missing from `values` is a programming error, so it throws. */
export function renderTemplate(text: string, values: Record<string, string>): string {
  return text.replace(TOKEN, (_, name: string) => {
    const v = values[name];
    if (v === undefined) throw new Error(`Missing value for placeholder {{${name}}}`);
    return v;
  });
}

// GSM 03.38 basic set and its extension table (the extension characters count twice).
const GSM_BASIC = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXT = "^{}\\[~]|€\f";

/** SMS length and parts: GSM-7 (160 / 153 per part) or, for any other character such as Bangla, Unicode (70 / 67). */
export function smsSegments(text: string): { encoding: "GSM-7" | "Unicode"; length: number; segments: number } {
  let gsm = true;
  let units = 0;
  for (const ch of text) {
    if (GSM_BASIC.includes(ch)) units += 1;
    else if (GSM_EXT.includes(ch)) units += 2;
    else { gsm = false; break; }
  }
  if (gsm) return { encoding: "GSM-7", length: units, segments: units === 0 ? 0 : units <= 160 ? 1 : Math.ceil(units / 153) };
  const u16 = text.length; // UCS-2 code units
  return { encoding: "Unicode", length: u16, segments: u16 <= 70 ? 1 : Math.ceil(u16 / 67) };
}

/** Recipient as shown in lists and the CSV: 01712345678 → 017••••5678, rahim@example.com → r•••@example.com. */
export function maskRecipient(channel: ChannelName, recipient: string): string {
  if (channel === "EMAIL") {
    const at = recipient.lastIndexOf("@");
    if (at < 1) return "•••";
    return `${recipient[0]}•••${recipient.slice(at)}`;
  }
  const digits = recipient.replace(/\s+/g, "");
  if (digits.length < 8) return "•••";
  return `${digits.slice(0, 3)}••••${digits.slice(-4)}`;
}

/** Bangladesh mobile (01XXXXXXXXX, optionally +880 / 880): the 11-digit local form, or null. */
export function normaliseBdMobile(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const d = raw.replace(/[\s-]/g, "").replace(/^\+?880/, "0");
  return /^01[3-9]\d{8}$/.test(d) ? d : null;
}

export function validEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const e = raw.trim();
  return e.length <= 254 && /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/.test(e) ? e : null;
}

/**
 * A short, safe reason for the delivery log: the error's code or first line, with addresses, host names, URLs,
 * long tokens and the given secrets removed, cut to 300 characters. Never a stack.
 */
export function sanitiseError(err: unknown, secrets: (string | undefined | null)[] = []): string {
  const e = err as { code?: unknown; responseCode?: unknown; message?: unknown } | null;
  const code = typeof e?.code === "string" && /^[A-Z_]{2,32}$/.test(e.code) ? e.code : null;
  const response = typeof e?.responseCode === "number" ? `SMTP ${e.responseCode}` : null;
  let msg = typeof e?.message === "string" ? e.message : typeof err === "string" ? err : "Unknown error";
  msg = msg.split("\n")[0];
  for (const s of secrets) if (s && s.length >= 3) msg = msg.split(s).join("[redacted]");
  msg = msg
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[url]")
    .replace(/[^\s@]+@[^\s@]+/g, "[address]")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "[host]")
    .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\.[a-z]{2,}(?::\d+)?\b/gi, "[host]")
    .replace(/\b[A-Za-z0-9+/=_-]{24,}\b/g, "[redacted]");
  const parts = [code, response, msg.trim()].filter(Boolean);
  return parts.join(": ").slice(0, MAX_ERROR) || "Unknown error";
}

/** Worker back-off after failed attempt n (1-based): 1, 2, 4, 8, 16 minutes. */
export function backoffMs(attempt: number): number {
  return 60_000 * 2 ** Math.max(0, Math.min(attempt, 5) - 1);
}

export const STATUS_LABELS: Record<string, string> = { QUEUED: "Queued", SENDING: "Sending", SENT: "Sent", FAILED: "Failed" };
export const LOG_ONLY_REF = "LOG_ONLY";
export const LOG_ONLY_LABEL = "Logged only — no SMS provider";

/** Status as shown: an SMS "sent" by the log-only driver is shown as logged only (OD-20). */
export function statusLabel(channel: ChannelName, status: string, providerRef: string | null): string {
  if (status === "SENT" && channel === "SMS" && providerRef === LOG_ONLY_REF) return LOG_ONLY_LABEL;
  return STATUS_LABELS[status] ?? status;
}
