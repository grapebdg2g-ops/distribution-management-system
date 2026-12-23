/**
 * Phase 4 Step 11 security scan: the Phase 4 endpoints keep the CSRF, origin, authentication and
 * permission rules, and the protected tables refuse TRUNCATE (migration 20261219000900).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { ownerDb } from "../owner-db";
import { POST as lockRoute } from "@/app/api/v1/financial-years/[id]/lock/route";
import { POST as unlockRoute } from "@/app/api/v1/financial-years/[id]/unlock-requests/route";
import { POST as closeRoute } from "@/app/api/v1/financial-years/[id]/close-requests/route";
import { POST as voucherPost } from "@/app/api/v1/vouchers/route";
import { GET as dashboardGet } from "@/app/api/v1/dashboard/route";
import { GET as reportGet } from "@/app/api/v1/accounting/reports/[report]/route";
import { req, ctx, call } from "../http";
import { freshDb, superAdmin, userWithCustomRole, userWithRole } from "../helpers";

let fyId: string;
let accountant: Awaited<ReturnType<typeof userWithRole>>;

beforeAll(async () => {
  await freshDb();
  await superAdmin();
  accountant = await userWithRole("ACCOUNTANT");
  fyId = (await prisma.financialYear.findFirstOrThrow({ where: { isCurrent: true } })).id;
});

const body = { lockedThrough: "2026-07-01" };

describe("Phase 4 endpoints: CSRF, origin and sign-in", () => {
  it("refuses a state change without the CSRF token, with a wrong one, or from a foreign origin", async () => {
    const noToken = await lockRoute(req(`/api/v1/financial-years/${fyId}/lock`, { method: "POST", body, token: accountant.token, headers: { "idempotency-key": "sec-key-0001" } }), ctx({ id: fyId }));
    expect(noToken.status).toBe(403);
    expect((await noToken.json()).error.code).toBe("CSRF_FAILED");
    const wrong = await lockRoute(req(`/api/v1/financial-years/${fyId}/lock`, { method: "POST", body, token: accountant.token, csrf: "x".repeat(43), headers: { "idempotency-key": "sec-key-0002" } }), ctx({ id: fyId }));
    expect((await wrong.json()).error.code).toBe("CSRF_FAILED");
    const foreign = await lockRoute(req(`/api/v1/financial-years/${fyId}/lock`, { method: "POST", body, token: accountant.token, csrf: accountant.csrf, headers: { origin: "https://evil.example", "idempotency-key": "sec-key-0003" } }), ctx({ id: fyId }));
    expect((await foreign.json()).error.code).toBe("CSRF_FAILED");
    expect((await prisma.financialYear.findUniqueOrThrow({ where: { id: fyId } })).lockedThrough).toBeNull();
  });

  it("refuses every Phase 4 endpoint without a session", async () => {
    for (const [route, path] of [[lockRoute, "lock"], [unlockRoute, "unlock-requests"], [closeRoute, "close-requests"]] as const) {
      const res = await route(req(`/api/v1/financial-years/${fyId}/${path}`, { method: "POST", body, headers: { "idempotency-key": "sec-key-0004" } }), ctx({ id: fyId }));
      expect(res.status).toBe(401);
    }
    expect((await voucherPost(req("/api/v1/vouchers", { method: "POST", body: {} }), ctx())).status).toBe(401);
    expect((await dashboardGet(req("/api/v1/dashboard"), ctx())).status).toBe(401);
    expect((await reportGet(req("/api/v1/accounting/reports/trial-balance"), ctx({ report: "trial-balance" }))).status).toBe(401);
  });

  it("refuses statements, ledgers and CSV exports without the matching permissions", async () => {
    const none = await userWithCustomRole("SEC_NONE", [["dashboard", "VIEW"]]);
    expect((await call(reportGet, "/api/v1/accounting/reports/trial-balance", none, { params: { report: "trial-balance" } })).status).toBe(403);
    const viewer = await userWithCustomRole("SEC_REPORTS", [["reports", "VIEW"]]);
    expect((await call(reportGet, "/api/v1/accounting/reports/trial-balance", viewer, { params: { report: "trial-balance" } })).status).toBe(200);
    expect((await call(reportGet, "/api/v1/accounting/reports/trial-balance?format=csv", viewer, { params: { report: "trial-balance" } })).status).toBe(403);
    expect((await call(reportGet, "/api/v1/accounting/reports/general-ledger", viewer, { params: { report: "general-ledger" } })).status).toBe(403);
  });

  it("does not run SQL hidden in report parameters", async () => {
    const r = await call(reportGet, `/api/v1/accounting/reports/trial-balance?asOf=${encodeURIComponent("2026'--")}`, accountant, { params: { report: "trial-balance" } });
    expect(r.status).toBe(422); // rejected as an invalid date, never reaches the database
    const l = await call(reportGet, `/api/v1/accounting/reports/general-ledger?accountId=${encodeURIComponent("x' OR '1'='1")}&from=2026-07-01&to=2026-12-01`, accountant, { params: { report: "general-ledger" } });
    expect(l.status).toBe(404);
  });
});

describe("protected tables refuse TRUNCATE", () => {
  it.each(["audit_logs", "journal_entries", "journal_entry_lines", "stock_movements", "approval_requests", "financial_year_unlocks", "financial_years", "transactions", "expenses", "incomes", "sales", "customers"])(
    "%s", async (table) => {
      await expect(ownerDb.$executeRawUnsafe(`TRUNCATE "${table}" CASCADE`)).rejects.toThrow(new RegExp(`DMS_IMMUTABLE: ${table} cannot be truncated`));
    },
  );

  it("the audit log stays complete", async () => {
    await withTx((tx) => tx.auditLog.create({ data: { userId: accountant.user.id, action: "PERIOD_LOCK", entity: "FinancialYear", entityId: fyId } }));
    const n = await prisma.auditLog.count();
    expect(n).toBeGreaterThan(0);
    await expect(ownerDb.$executeRawUnsafe(`DELETE FROM "audit_logs"`)).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(ownerDb.$executeRawUnsafe(`UPDATE "audit_logs" SET "action" = 'X'`)).rejects.toThrow(/DMS_IMMUTABLE/);
    expect(await prisma.auditLog.count()).toBe(n);
  });
});
