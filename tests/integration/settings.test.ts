import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import {
  getSettings, updateSettings, updateCompany, createFinancialYear, setCurrentFinancialYear, listSequences, updateSequence, getCompany, updateLogo,
} from "@/server/modules/settings/service";
import { freshDb, meta, superAdmin, userWithRole } from "../helpers";

beforeEach(async () => {
  await freshDb();
});

const PNG_1PX = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");

describe("settings", () => {
  it("returns defaults when nothing is stored", async () => {
    const s = await getSettings();
    expect(s["vat.enabled"]).toBe(false);
    expect(s["general.currency"]).toBe("BDT");
  });

  it("validates values and audits changes with before/after", async () => {
    const sa = await superAdmin();
    await expect(updateSettings(sa.auth, { "discount.maxItemDiscountPercent": "150" }, meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(updateSettings(sa.auth, { "no.such.key": true }, meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const r = await updateSettings(sa.auth, { "discount.maxItemDiscountPercent": "20", "notify.lowStock": true }, meta);
    expect(r.changed).toEqual(["discount.maxItemDiscountPercent"]); // unchanged keys not rewritten
    expect((await getSettings())["discount.maxItemDiscountPercent"]).toBe("20");
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "UPDATE_SETTINGS" } });
    expect(log.before).toEqual({ "discount.maxItemDiscountPercent": "100" });
    expect(log.after).toEqual({ "discount.maxItemDiscountPercent": "20" });
  });

  it("sensitive settings (VAT, stock policy) require settings:APPROVE", async () => {
    const manager = await userWithRole("MANAGER");
    const role = await prisma.role.findUniqueOrThrow({ where: { code: "MANAGER" } });
    const editPerm = await prisma.permission.findUniqueOrThrow({ where: { module_action: { module: "settings", action: "EDIT" } } });
    await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: editPerm.id } });
    const { validateSession } = await import("@/server/auth/session");
    const ctx = (await validateSession(prisma, manager.token))!;
    await expect(updateSettings(ctx, { "vat.enabled": true }, meta)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(updateSettings(ctx, { "payments.overdrawPolicy": "ALLOW" }, meta)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(updateSettings(ctx, { "discount.maxInvoiceDiscountPercent": "10" }, meta)).resolves.toBeTruthy();
  });

  it("enabling VAT activates the VAT ledger accounts; disabling deactivates them", async () => {
    const sa = await superAdmin();
    await updateSettings(sa.auth, { "vat.enabled": true, "vat.defaultRate": "15" }, meta);
    expect((await prisma.chartOfAccount.findUniqueOrThrow({ where: { systemKey: "VAT_OUTPUT" } })).isActive).toBe(true);
    await updateSettings(sa.auth, { "vat.enabled": false }, meta);
    expect((await prisma.chartOfAccount.findUniqueOrThrow({ where: { systemKey: "VAT_INPUT" } })).isActive).toBe(false);
  });

  it("updates the company profile and logo (validated by content, not extension)", async () => {
    const sa = await superAdmin();
    await updateCompany(sa.auth, { name: "QL Distribution", email: "info@example.com", mobile: "01700000000" }, meta);
    expect((await getCompany()).name).toBe("QL Distribution");
    await expect(updateLogo(sa.auth, Buffer.from("<svg>not allowed</svg>"), meta)).rejects.toThrow(/PNG, JPEG or WebP/);
    const c = await updateLogo(sa.auth, PNG_1PX, meta);
    expect(c.logoPath).toMatch(/^logo\/[0-9a-f]{24}\.png$/);
    expect((await updateLogo(sa.auth, null, meta)).logoPath).toBeNull();
  });
});

describe("financial years & numbering", () => {
  it("creates a non-overlapping year with its own sequences and switches the current year", async () => {
    const sa = await superAdmin();
    await expect(createFinancialYear(sa.auth, { name: "Overlap", startDate: "2027-01-01", endDate: "2027-12-31" }, meta)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(createFinancialYear(sa.auth, { name: "Bad", startDate: "2027-07-01", endDate: "2027-06-30" }, meta)).rejects.toThrow();
    const fy = await createFinancialYear(sa.auth, { name: "FY 2027-28", startDate: "2027-07-01", endDate: "2028-06-30" }, meta);
    expect(fy.isCurrent).toBe(false);
    const seqs = await listSequences(fy.id);
    expect(seqs.find((s) => s.docType === "SALE")?.prefix).toBe("INV-2728-");
    await setCurrentFinancialYear(sa.auth, fy.id, meta);
    expect((await prisma.financialYear.findFirstOrThrow({ where: { isCurrent: true } })).id).toBe(fy.id);
  });

  it("lets admins change prefixes but never move numbering backwards", async () => {
    const sa = await superAdmin();
    const fy = await prisma.financialYear.findFirstOrThrow({ where: { isCurrent: true } });
    const sale = (await listSequences(fy.id)).find((s) => s.docType === "SALE")!;
    await updateSequence(sa.auth, sale.id, { prefix: "QL-INV-", padding: 5, nextNumber: 100 }, meta);
    await expect(updateSequence(sa.auth, sale.id, { prefix: "QL-INV-", padding: 5, nextNumber: 50 }, meta)).rejects.toThrow(/cannot go back/);
    const { withTx } = await import("@/server/db");
    const { nextDocNumber } = await import("@/server/posting/numbering");
    expect(await withTx((tx) => nextDocNumber(tx, "SALE", "2026-12-15"))).toBe("QL-INV-00100");
  });
});
