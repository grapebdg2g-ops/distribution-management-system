import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createSale, postSale, reverseSale } from "@/server/modules/sales/service";
import { createSalesReturn, postSalesReturn } from "@/server/modules/sales/returns";
import { createCollection } from "@/server/modules/sales/collections";
import { createCustomer } from "@/server/modules/customers/service";
import { collectionsRegister, grossProfitRegister, returnsRegister, salesRegister } from "@/server/modules/sales/registers";
import { GET as exportGet } from "@/app/api/v1/sales/registers/export/route";
import { freshDb, fundAccount, makeSellable, meta, receiveStock, superAdmin, TODAY, userWithCustomRole, userWithRole } from "../helpers";
import { call } from "../http";
import type { AuthContext } from "@/server/auth/session";

let admin: AuthContext;
const f = { from: "2026-12-01", to: TODAY };

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
});

describe("sales registers (plan §1.9)", () => {
  it("sales, collections, returns and gross profit agree with the postings", async () => {
    const cash = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
    await fundAccount(cash, "1000");
    const soap = await makeSellable({ name: "Soap", wholesale: "100", retail: "100" });
    await receiveStock(soap.id, "50", "80");
    const dealer = await createCustomer(admin, { name: "Karim Traders", mobile: "01812345678", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "50000" }, meta);
    const mk = async (qty: string, extra: Record<string, unknown> = {}) => {
      const s = await createSale(admin, { date: TODAY, customerId: dealer.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty, discount: "10" }], invoiceDiscount: "40", ...extra }, meta);
      await postSale(admin, s.id, {}, meta);
      return s.id;
    };
    const a = await mk("10"); // 1000 − 10 − 40 = 950, cost 800
    const b = await mk("5", { deliveryCharge: "30" }); // 500 − 10 − 40 + 30 = 480, cost 400
    await reverseSale(admin, b, { date: TODAY, reason: "Entered twice" }, meta);
    await createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cash, amount: "300", reference: "TX-1" }, meta);
    const line = await prisma.saleItem.findFirstOrThrow({ where: { saleId: a } });
    const r = await createSalesReturn(admin, { date: TODAY, saleId: a, items: [{ saleItemId: line.id, qty: "2" }] }, meta);
    await postSalesReturn(admin, r.id, {}, meta);

    const sales = await salesRegister(f);
    expect(sales.rows.map((x) => x.status)).toEqual(["POSTED", "REVERSED"]);
    expect(sales.totals).toMatchObject({ invoices: 1, gross: "1000.00", itemDiscount: "10.00", invoiceDiscount: "40.00", total: "950.00" });
    expect((await collectionsRegister(f)).totals).toMatchObject({ receipts: 1, amount: "300.00", later: "300.00" });
    const ret = await returnsRegister(f);
    expect(ret.totals).toMatchObject({ returns: 1, credit: "190.00", cost: "160.00", credited: "190.00" });
    const gp = await grossProfitRegister(f);
    // (990 − 40) − 800 − 190 + 160 = 120 on net 760
    expect(gp.rows.map((x) => [x.netSales, x.cogs, x.returns, x.returnedCost, x.profit, x.margin])).toEqual([["950.00", "800.00", "190.00", "160.00", "120.00", "15.8"]]);
    expect(gp.totals.profit).toBe("120.00");
  });

  it("CSV export needs sales:EXPORT; the gross-profit register also needs reports:EXPORT", async () => {
    const manager = await userWithRole("SALES_MANAGER");
    const ok = await call(exportGet, "/api/v1/sales/registers/export?tab=sales", manager);
    expect(ok.status).toBe(200);
    expect(ok.text.split("\n")[0]).toContain("Invoice");
    expect((await call(exportGet, "/api/v1/sales/registers/export?tab=profit", manager)).status).toBe(200);
    const exporter = await userWithCustomRole("SALES_EXPORT_ONLY", [["sales", "VIEW"], ["sales", "EXPORT"]]);
    expect((await call(exportGet, "/api/v1/sales/registers/export?tab=collections", exporter)).status).toBe(200);
    expect((await call(exportGet, "/api/v1/sales/registers/export?tab=profit", exporter)).status).toBe(403);
    const sr = await userWithRole("SALES_REPRESENTATIVE");
    expect((await call(exportGet, "/api/v1/sales/registers/export?tab=sales", sr)).status).toBe(403);
  });
});
