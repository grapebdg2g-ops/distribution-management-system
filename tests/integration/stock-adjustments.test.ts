import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createPurchase, postPurchase } from "@/server/modules/purchases/service";
import {
  allStock, createAdjustment, decideAdjustment, deleteAdjustment, getAdjustment, listMovements, listStock, productStockCard, submitAdjustment, updateAdjustment, valuationCheck,
} from "@/server/modules/stock/service";
import { decide } from "@/server/modules/approvals/decide";
import { systemAccount } from "@/server/posting/accounts";
import { accountBalance } from "@/server/posting/ledger";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, makeProduct, meta, superAdmin, userWithRole } from "../helpers";
import type { AuthContext } from "@/server/auth/session";

let admin: AuthContext;
let maker: AuthContext;
let checker: AuthContext;
let soap: { id: string };
let rice: { id: string };

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  maker = (await userWithRole("DATA_ENTRY_OPERATOR")).auth;
  checker = (await userWithRole("ADMIN")).auth;
  soap = await makeProduct({ name: "Soap", minStock: "5" });
  rice = await makeProduct({ name: "Rice", kg: true });
  const supplierId = (await prisma.supplier.create({ data: { code: "S1", companyName: "Karim Traders", mobile: "01711111111" } })).id;
  const p = await createPurchase(admin, {
    date: "2026-12-01", supplierId, items: [{ productId: soap.id, qty: "10", rate: "50" }, { productId: rice.id, qty: "100.5", rate: "80" }],
  }, meta);
  await postPurchase(admin, p.id, {}, meta);
});

const bal = async (key: string) => (await accountBalance(prisma, (await systemAccount(prisma, key as never)).id)).toFixed(2);
const ledgersOk = async () => expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);

describe("stock levels & valuation", () => {
  it("lists quantities and values from the ledger, filters low stock and values as of a date", async () => {
    const all = await listStock({ page: 1, pageSize: 20, dir: "asc" } as never);
    expect(all.totals).toEqual({ qty: "110.500", value: "8540.00" });
    const s = all.rows.find((r) => r.id === soap.id)!;
    expect(s).toMatchObject({ qty: "10.000", value: "500.00", avgCost: "50.0000", isLow: false });
    expect((await listStock({ page: 1, pageSize: 20, dir: "asc", asOf: "2026-11-30" } as never)).totals.value).toBe("0.00");
    expect((await allStock({ page: 1, pageSize: 20, dir: "asc", state: "out" } as never)).rows).toHaveLength(0);
    expect(await valuationCheck()).toMatchObject({ stockLedger: "8540.00", generalLedger: "8540.00", matches: true });
  });

  it("shows a stock card with running balances and document references", async () => {
    const card = await productStockCard(soap.id);
    expect(card.rows).toHaveLength(1);
    expect(card.rows[0]).toMatchObject({ balanceQty: "10.000", balanceValue: "500.00", ref: { no: "PUR-2627-000001" } });
    const mv = await listMovements({ page: 1, pageSize: 20, dir: "desc", productId: rice.id } as never);
    expect(mv.total).toBe(1);
  });
});

describe("stock adjustments (maker-checker)", () => {
  it("posts only when another user approves: losses at average cost, gains at the stated cost", async () => {
    const a = await createAdjustment(maker, {
      date: "2026-12-10", reason: "CORRECTION",
      items: [{ productId: soap.id, qty: "-2" }, { productId: rice.id, qty: "0.5", unitCost: "80" }],
    }, meta);
    await submitAdjustment(maker, a.id, meta);
    expect((await getAdjustment(a.id)).pending).toBeTruthy();
    await expect(decideAdjustment(maker, a.id, "APPROVED", null, meta)).rejects.toMatchObject({ code: "FORBIDDEN" });

    const res = await decideAdjustment(checker, a.id, "APPROVED", null, meta);
    expect(res).toMatchObject({ status: "POSTED", adjustmentNo: "ADJ-2627-000001" });
    const full = await getAdjustment(a.id);
    expect(full).toMatchObject({ status: "POSTED", netValue: "-60.00", approvedBy: "Admin User" });
    expect(await bal("STOCK_LOSS")).toBe("100.00");
    expect(await bal("OTHER_INCOME")).toBe("40.00");
    expect((await prisma.inventory.findFirstOrThrow({ where: { productId: soap.id } })).qtyOnHand.toString()).toBe("8");
    expect((await prisma.approvalRequest.findFirstOrThrow({ where: { entityId: a.id } })).status).toBe("APPROVED");
    await ledgersOk();
  });

  it("uses the damage account for damaged goods and the approvals screen entry point posts too", async () => {
    const a = await createAdjustment(maker, { date: "2026-12-10", reason: "DAMAGE", items: [{ productId: soap.id, qty: "-1" }] }, meta);
    const { approvalId } = await submitAdjustment(maker, a.id, meta);
    await decide(checker, approvalId, "APPROVED", null, meta);
    expect(await bal("STOCK_DAMAGE")).toBe("50.00");
    expect((await prisma.stockMovement.findFirstOrThrow({ where: { sourceId: a.id } })).type).toBe("DAMAGE");
  });

  it("refuses negative stock and leaves the request pending", async () => {
    const a = await createAdjustment(maker, { date: "2026-12-10", reason: "LOSS", items: [{ productId: soap.id, qty: "-11" }] }, meta);
    await submitAdjustment(maker, a.id, meta);
    await expect(decideAdjustment(checker, a.id, "APPROVED", null, meta)).rejects.toMatchObject({ code: "BUSINESS_RULE" });
    expect((await getAdjustment(a.id)).status).toBe("DRAFT");
    expect((await prisma.approvalRequest.findFirstOrThrow({ where: { entityId: a.id } })).status).toBe("PENDING");
  });

  it("validates input: reasons that only remove stock, missing gain cost, whole pieces, duplicates", async () => {
    const bad = (items: unknown[], reason = "CORRECTION") => createAdjustment(maker, { date: "2026-12-10", reason, items }, meta);
    await expect(bad([{ productId: soap.id, qty: "2", unitCost: "5" }], "DAMAGE")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(bad([{ productId: soap.id, qty: "2" }])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(bad([{ productId: soap.id, qty: "-0.5" }])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(bad([{ productId: soap.id, qty: "-1" }, { productId: soap.id, qty: "-1" }])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(bad([{ productId: soap.id, qty: "0" }])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("rejection needs a note; editing withdraws the request; posted adjustments cannot change", async () => {
    const a = await createAdjustment(maker, { date: "2026-12-10", reason: "LOSS", items: [{ productId: soap.id, qty: "-1" }] }, meta);
    await submitAdjustment(maker, a.id, meta);
    await expect(decideAdjustment(checker, a.id, "REJECTED", "", meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await updateAdjustment(maker, a.id, { date: "2026-12-10", reason: "LOSS", items: [{ productId: soap.id, qty: "-3" }] }, meta);
    expect((await prisma.approvalRequest.findFirstOrThrow({ where: { entityId: a.id } })).status).toBe("CANCELLED");
    await expect(decideAdjustment(checker, a.id, "APPROVED", null, meta)).rejects.toMatchObject({ code: "BUSINESS_RULE" });

    await submitAdjustment(maker, a.id, meta);
    await decideAdjustment(checker, a.id, "REJECTED", "Count again", meta);
    expect((await getAdjustment(a.id)).status).toBe("DRAFT");
    await submitAdjustment(maker, a.id, meta);
    await decideAdjustment(checker, a.id, "APPROVED", null, meta);
    await expect(updateAdjustment(maker, a.id, { date: "2026-12-10", reason: "LOSS", items: [{ productId: soap.id, qty: "-1" }] }, meta)).rejects.toMatchObject({ code: "BUSINESS_RULE" });
    await expect(deleteAdjustment(maker, a.id, meta)).rejects.toMatchObject({ code: "BUSINESS_RULE" });
  });

  it("a back-dated adjustment can only be approved by an Admin", async () => {
    const a = await createAdjustment(maker, { date: "2026-11-30", reason: "FOUND", items: [{ productId: soap.id, qty: "1", unitCost: "50" }] }, meta);
    await submitAdjustment(maker, a.id, meta);
    const manager = (await userWithRole("MANAGER")).auth;
    await expect(decideAdjustment(manager, a.id, "APPROVED", null, meta)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await decideAdjustment(checker, a.id, "APPROVED", null, meta);
    await ledgersOk();
  });
});
