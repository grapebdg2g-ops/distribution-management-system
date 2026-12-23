import "server-only";
import nodemailer, { type Transporter } from "nodemailer";
import { LOG_ONLY_REF, maskRecipient } from "@/lib/messaging";
import { smsDriverName, smtpConfig, type Env, type SmtpConfig } from "./config";

/** One message as the worker hands it to a driver. */
export interface OutgoingMessage {
  id: string;
  event: string;
  channel: "SMS" | "EMAIL";
  recipient: string;
  subject: string | null;
  body: string;
}

export interface Driver {
  send(m: OutgoingMessage): Promise<{ providerRef: string }>;
}

export class NotConfiguredError extends Error {
  code = "NOT_CONFIGURED";
  constructor(message: string) {
    super(message);
    this.name = "NotConfiguredError";
  }
}

/**
 * SMS log-only driver (P5-Q15): nothing leaves the machine. One line per message to the worker's log, with the
 * mobile masked and no message text; the delivery log row keeps the full record.
 */
export function logSmsDriver(log: (line: string) => void = (l) => console.log(l)): Driver {
  return {
    async send(m) {
      log(`[sms:log-only] message ${m.id} ${m.event} to ${maskRecipient("SMS", m.recipient)}, ${m.body.length} characters, not sent (no SMS provider approved)`);
      return { providerRef: LOG_ONLY_REF };
    },
  };
}

/** Builds the nodemailer transport. Tests pass their own (in-memory JSON transport); nothing here opens a socket. */
export type TransportFactory = (cfg: SmtpConfig) => Transporter;

export const smtpTransport: TransportFactory = (cfg) =>
  nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: cfg.user ? { user: cfg.user, pass: cfg.password } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    logger: false,
    debug: false,
  });

/** E-mail through SMTP. Without SMTP_HOST every send fails as "not configured" (OD-19: none should be queued). */
export function smtpEmailDriver(env: Env = process.env, factory: TransportFactory = smtpTransport): Driver {
  const cfg = smtpConfig(env);
  if (!cfg) {
    return {
      async send() {
        throw new NotConfiguredError("E-mail is not configured (SMTP_HOST is not set)");
      },
    };
  }
  const transport = factory(cfg);
  return {
    async send(m) {
      const info = await transport.sendMail({ from: cfg.from, to: m.recipient, subject: m.subject ?? "", text: m.body });
      const ref = typeof info.messageId === "string" && info.messageId ? info.messageId.slice(0, 200) : "SMTP";
      return { providerRef: ref };
    },
  };
}

export interface Drivers {
  SMS: Driver;
  EMAIL: Driver;
}

/** The worker's drivers. Refuses an SMS_DRIVER other than "log" and invalid SMTP settings before anything is sent. */
export function defaultDrivers(env: Env = process.env, opts: { log?: (line: string) => void; transport?: TransportFactory } = {}): Drivers {
  smsDriverName(env);
  return { SMS: logSmsDriver(opts.log), EMAIL: smtpEmailDriver(env, opts.transport) };
}
