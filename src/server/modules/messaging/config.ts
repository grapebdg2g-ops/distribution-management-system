import "server-only";

/**
 * Messaging configuration (docs/PHASE5_STEP7_PLAN.md §4). Credentials come only from environment variables and
 * are never returned, logged or stored: callers get "configured / not configured" and, for the worker, an
 * object passed straight to the SMTP transport.
 */

/** Environment variables (process.env or a test map). */
export type Env = Record<string, string | undefined>;

export class MessagingConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MessagingConfigError";
  }
}

/** SMS: only the log-only driver exists (P5-Q15: no provider approved). Any other value is refused. */
export function smsDriverName(env: Env = process.env): "log" {
  const v = (env.SMS_DRIVER ?? "").trim();
  if (v === "" || v === "log") return "log";
  throw new MessagingConfigError(
    "SMS_DRIVER must be \"log\" (or unset): no SMS provider is approved, so SMS are recorded in the delivery log and never sent",
  );
}

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  password?: string;
  from: string;
}

/** E-mail is configured when SMTP_HOST is set (OD-19); without it no e-mail is queued. */
export function emailConfigured(env: Env = process.env): boolean {
  return (env.SMTP_HOST ?? "").trim() !== "";
}

/** Validated SMTP settings, or null when SMTP_HOST is not set. Errors name the variable, never its value. */
export function smtpConfig(env: Env = process.env): SmtpConfig | null {
  const host = (env.SMTP_HOST ?? "").trim();
  if (!host) return null;
  const portRaw = (env.SMTP_PORT ?? "587").trim();
  if (!/^\d{1,5}$/.test(portRaw) || Number(portRaw) < 1 || Number(portRaw) > 65535) {
    throw new MessagingConfigError("SMTP_PORT must be a port number from 1 to 65535");
  }
  const secureRaw = (env.SMTP_SECURE ?? "").trim().toLowerCase();
  if (!["", "true", "false"].includes(secureRaw)) throw new MessagingConfigError("SMTP_SECURE must be true or false");
  const from = (env.SMTP_FROM ?? "").trim();
  if (!from) throw new MessagingConfigError("SMTP_FROM must be set when SMTP_HOST is set (the sender address of every e-mail)");
  const user = (env.SMTP_USER ?? "").trim() || undefined;
  const password = env.SMTP_PASSWORD || undefined;
  if (!!user !== !!password) throw new MessagingConfigError("SMTP_USER and SMTP_PASSWORD must be set together");
  const port = Number(portRaw);
  return { host, port, secure: secureRaw === "" ? port === 465 : secureRaw === "true", user, password, from };
}

/** Values that must never appear in a stored error (used by sanitiseError). */
export function messagingSecrets(env: Env = process.env): string[] {
  return [env.SMTP_PASSWORD, env.SMTP_USER, env.SMTP_HOST].filter((v): v is string => !!v && v.length >= 3);
}

/** What the settings page and API may show. */
export function messagingStatus(env: Env = process.env) {
  let email: "configured" | "not configured" | "invalid" = "not configured";
  try {
    email = smtpConfig(env) ? "configured" : "not configured";
  } catch {
    email = "invalid";
  }
  let sms: "log-only" | "invalid" = "log-only";
  try {
    smsDriverName(env);
  } catch {
    sms = "invalid";
  }
  return { email, sms };
}
