/**
 * Phase 5 Step 7a — messaging helpers and configuration (docs/PHASE5_STEP7_PLAN.md §4, §5, §9): placeholders,
 * rendering, SMS length, masking, error sanitising, back-off, the log-only SMS rule and SMTP settings.
 */
import { describe, expect, it } from "vitest";
import {
  EVENT_PLACEHOLDERS, SAMPLE_VALUES, backoffMs, maskRecipient, normaliseBdMobile, placeholdersIn, renderTemplate,
  sanitiseError, smsSegments, statusLabel, templateProblems, validEmail, MESSAGE_EVENTS,
} from "@/lib/messaging";
import { MessagingConfigError, emailConfigured, messagingStatus, smsDriverName, smtpConfig } from "@/server/modules/messaging/config";

describe("templates", () => {
  it("lists placeholders and refuses unknown ones per event", () => {
    expect(placeholdersIn("Hi {{customer_name}}, {{ amount }} and {{customer_name}}")).toEqual(["customer_name", "amount"]);
    expect(templateProblems("PAYMENT_RECEIVED", "Dear {{customer_name}}, {{amount}} on {{date}}")).toEqual([]);
    const p = templateProblems("PAYMENT_RECEIVED", "{{product_name}} {{nid}}");
    expect(p).toHaveLength(1);
    expect(p[0]).toContain("{{product_name}}, {{nid}}");
    expect(templateProblems("LOW_STOCK", "Stock {{qty")).toEqual(["Unmatched {{ or }}"]);
    expect(templateProblems("DUE_REMINDER", "due }} now")).toEqual(["Unmatched {{ or }}"]);
  });

  it("renders values and throws when a value is missing", () => {
    expect(renderTemplate("Dear {{customer_name}}: {{ due }}", { customer_name: "Rahim Store", due: "৳1,000.00" })).toBe("Dear Rahim Store: ৳1,000.00");
    expect(() => renderTemplate("{{due}}", {})).toThrow("Missing value for placeholder {{due}}");
  });

  it("has sample values for every placeholder of every event", () => {
    for (const e of MESSAGE_EVENTS) for (const name of EVENT_PLACEHOLDERS[e]) expect(SAMPLE_VALUES[e][name], `${e}.${name}`).toBeTruthy();
  });
});

describe("SMS length", () => {
  it("counts GSM-7 (extension characters twice) and Unicode such as Bangla", () => {
    expect(smsSegments("")).toEqual({ encoding: "GSM-7", length: 0, segments: 0 });
    expect(smsSegments("a".repeat(160))).toEqual({ encoding: "GSM-7", length: 160, segments: 1 });
    expect(smsSegments("a".repeat(161))).toEqual({ encoding: "GSM-7", length: 161, segments: 2 });
    expect(smsSegments("€[]")).toEqual({ encoding: "GSM-7", length: 6, segments: 1 });
    expect(smsSegments("প্রিয় গ্রাহক").encoding).toBe("Unicode");
    expect(smsSegments("৳".repeat(70)).segments).toBe(1);
    expect(smsSegments("৳".repeat(71)).segments).toBe(2);
    expect(smsSegments("Paid ৳500").encoding).toBe("Unicode"); // the taka sign is not in GSM-7
  });
});

describe("recipients", () => {
  it("masks mobiles and e-mail addresses", () => {
    expect(maskRecipient("SMS", "01712345678")).toBe("017••••5678");
    expect(maskRecipient("EMAIL", "rahim@example.com")).toBe("r•••@example.com");
    expect(maskRecipient("SMS", "123")).toBe("•••");
    expect(maskRecipient("EMAIL", "nobody")).toBe("•••");
  });

  it("accepts Bangladesh mobiles in local or +880 form and valid e-mail addresses only", () => {
    expect(normaliseBdMobile("01712-345678")).toBe("01712345678");
    expect(normaliseBdMobile("+8801812345678")).toBe("01812345678");
    expect(normaliseBdMobile("8801912345678")).toBe("01912345678");
    expect(normaliseBdMobile("01212345678")).toBeNull();
    expect(normaliseBdMobile("0171234567")).toBeNull();
    expect(normaliseBdMobile(null)).toBeNull();
    expect(validEmail(" a.b@example.com ")).toBe("a.b@example.com");
    expect(validEmail("a@b")).toBeNull();
    expect(validEmail("a b@example.com")).toBeNull();
    expect(validEmail("x@example.com, y@example.com")).toBeNull();
  });
});

describe("error sanitising", () => {
  it("keeps a short reason and removes secrets, addresses, hosts, URLs and long tokens", () => {
    const err = Object.assign(new Error("Invalid login for smtp-user-7 at mail.example-smtp.com:587 using pw S3cr3t!Pass from 10.1.2.3 see https://example.com/x?token=abc rahim@example.com abcdefghijklmnopqrstuvwxyz0123456789\n    at Socket.<anonymous> (/srv/app/node_modules/x.js:1:1)"), { code: "EAUTH", responseCode: 535 });
    const s = sanitiseError(err, ["S3cr3t!Pass", "smtp-user-7"]);
    expect(s.startsWith("EAUTH: SMTP 535: Invalid login for [redacted] at [host] using pw [redacted]")).toBe(true);
    for (const leak of ["S3cr3t", "smtp-user-7", "mail.example-smtp.com", "10.1.2.3", "https://", "token=abc", "rahim@example.com", "abcdefghijklmnopqrstuvwxyz", "Socket", "node_modules"]) {
      expect(s).not.toContain(leak);
    }
    expect(sanitiseError(new Error("x".repeat(1000))).length).toBeLessThanOrEqual(300);
    expect(sanitiseError(undefined)).toBe("Unknown error");
    expect(sanitiseError({ code: "lowercase-not-a-code", message: "Timed out" })).toBe("Timed out");
  });
});

describe("worker timing and labels", () => {
  it("backs off 1, 2, 4, 8, 16 minutes", () => {
    expect([1, 2, 3, 4, 5].map(backoffMs)).toEqual([60_000, 120_000, 240_000, 480_000, 960_000]);
  });

  it("shows a log-only SMS as logged only (OD-20)", () => {
    expect(statusLabel("SMS", "SENT", "LOG_ONLY")).toBe("Logged only — no SMS provider");
    expect(statusLabel("EMAIL", "SENT", "<id@example.com>")).toBe("Sent");
    expect(statusLabel("SMS", "FAILED", null)).toBe("Failed");
  });
});

describe("configuration", () => {
  it("allows only the log-only SMS driver", () => {
    expect(smsDriverName({})).toBe("log");
    expect(smsDriverName({ SMS_DRIVER: "log" })).toBe("log");
    for (const v of ["twilio", "ssl-wireless", "LOG", "http"]) expect(() => smsDriverName({ SMS_DRIVER: v })).toThrow(MessagingConfigError);
  });

  it("treats e-mail as not configured without SMTP_HOST and validates SMTP settings without echoing values", () => {
    expect(emailConfigured({})).toBe(false);
    expect(smtpConfig({})).toBeNull();
    expect(smtpConfig({ SMTP_HOST: "smtp.example.com", SMTP_FROM: "DMS <no-reply@example.com>" })).toEqual({ host: "smtp.example.com", port: 587, secure: false, user: undefined, password: undefined, from: "DMS <no-reply@example.com>" });
    expect(smtpConfig({ SMTP_HOST: "h.example.com", SMTP_PORT: "465", SMTP_FROM: "a@example.com", SMTP_USER: "u", SMTP_PASSWORD: "p" })?.secure).toBe(true);
    const bad: [Record<string, string>, string][] = [
      [{ SMTP_HOST: "h.example.com", SMTP_PORT: "99999", SMTP_FROM: "a@example.com" }, "SMTP_PORT"],
      [{ SMTP_HOST: "h.example.com", SMTP_SECURE: "yes", SMTP_FROM: "a@example.com" }, "SMTP_SECURE"],
      [{ SMTP_HOST: "h.example.com" }, "SMTP_FROM"],
      [{ SMTP_HOST: "h.example.com", SMTP_FROM: "a@example.com", SMTP_PASSWORD: "TopSecret-77" }, "SMTP_USER and SMTP_PASSWORD"],
    ];
    for (const [env, name] of bad) {
      const e = (() => { try { smtpConfig(env); } catch (x) { return x as Error; } throw new Error("expected a refusal"); })();
      expect(e.message).toContain(name);
      expect(e.message).not.toContain("TopSecret");
      expect(e.message).not.toContain("h.example.com");
    }
    expect(messagingStatus({})).toEqual({ email: "not configured", sms: "log-only" });
    expect(messagingStatus({ SMTP_HOST: "h.example.com", SMTP_FROM: "a@example.com", SMS_DRIVER: "x" })).toEqual({ email: "configured", sms: "invalid" });
    expect(messagingStatus({ SMTP_HOST: "h.example.com" })).toEqual({ email: "invalid", sms: "log-only" });
  });
});
