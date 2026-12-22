/**
 * Phase 5 Step 10c (docs/PHASE5_STEP10_PLAN.md §11): what reaches the server's log and an e-mail's headers.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { inspect } from "node:util";
import nodemailer from "nodemailer";
import { prisma } from "@/server/db";
import { errorResponse } from "@/server/http/handler";
import { smtpEmailDriver } from "@/server/modules/messaging/drivers";
import { validEmail } from "@/lib/messaging";
import { freshDb, superAdmin } from "../helpers";

beforeAll(async () => { await freshDb(); await superAdmin(); });
afterEach(() => vi.restoreAllMocks());

describe("server log", () => {
  it("an unexpected database error is logged without the values of the query", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...a) => { lines.push(a.map((x) => (typeof x === "string" ? x : inspect(x, { depth: 10 }))).join(" ")); });
    const errors: [() => Promise<unknown>, RegExp][] = [
      [() => prisma.user.updateMany({ data: { passwordHash: "hash-in-query", mobile: "01712345678", nope: 1 } as never }), /Unknown argument `nope`/],
      [() => prisma.user.create({ data: { username: "x", passwordHash: "hash-in-query", mobile: "01712345678" } as never }), /Argument `\w+` is missing/],
      [() => prisma.$executeRaw`UPDATE "users" SET "username" = NULL, "passwordHash" = ${"hash-in-query"}, "mobile" = ${"01712345678"}`, /null value in column "username"/],
    ];
    for (const [run, expected] of errors) {
      const res = errorResponse(await run().then(() => { throw new Error("accepted"); }, (e: unknown) => e), "req-1");
      expect(res.status).toBe(500);
      expect((await res.json()).error.message).toBe("An unexpected error occurred");
      expect(lines.at(-1)).toMatch(expected); // still useful to find the bug
    }
    expect(lines).toHaveLength(3);
    expect(lines.join("\n")).not.toMatch(/hash-in-query|01712345678/);
  });
});

describe("e-mail headers", () => {
  it("a line break in a subject adds no header; an address with a line break is not an address", async () => {
    let raw = "", to: unknown;
    const driver = smtpEmailDriver({ SMTP_HOST: "smtp.invalid", SMTP_PORT: "587", SMTP_FROM: "dms@example.com" } as never, () => {
      const t = nodemailer.createTransport({ streamTransport: true, buffer: true });
      const send = t.sendMail.bind(t);
      return Object.assign(t, { sendMail: async (m: never) => {
        const info = (await send(m)) as unknown as { message: Buffer; envelope: { to: string[] }; messageId: string };
        raw = info.message.toString(); to = info.envelope.to;
        return info;
      } }) as never;
    });
    await driver.send({ id: "m1", event: "LOW_STOCK", recipient: "staff@example.com", subject: "Low stock\r\nBcc: other@example.com\r\n\r\nx", body: "text" } as never);
    expect(to).toEqual(["staff@example.com"]);
    expect(raw).not.toMatch(/^Bcc:/im);
    for (const bad of ["a@example.com\r\nBcc: b@example.com", "a@example.com\nb@example.com", "a@example.com,b@example.com", "a@example.com;b@example.com", "\"a\" <b@example.com>"]) expect(validEmail(bad), bad).toBeNull();
  });
});
