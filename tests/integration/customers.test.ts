import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ownerDb } from "../owner-db";
import { createCustomer, customerOptions, dueList, removeSpecialPrice, setCustomerStatus, setSpecialPrice, updateCustomer, listSpecialPrices } from "@/server/modules/customers/service";
import { createRep, updateRep, assertRepUsable, repOptions } from "@/server/modules/sr/service";
import { PATCH as customerPatch, DELETE as customerDelete } from "@/app/api/v1/customers/[id]/route";
import { POST as customersPost } from "@/app/api/v1/customers/route";
import { POST as srPost } from "@/app/api/v1/sr/route";
import { GET as srOptions } from "@/app/api/v1/sr/options/route";
import { freshDb, makeProduct, meta, superAdmin, userWithRole } from "../helpers";
import { call } from "../http";
import type { AuthContext } from "@/server/auth/session";

let admin: AuthContext;
const walkIn = () => prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
});

const base = { name: "Rahim Store", mobile: "01712345678", type: "RETAIL", defaultTier: "RETAIL", creditLimit: "5000" };

describe("customers", () => {
  it("creates customers with generated codes, refuses duplicates and audits changes", async () => {
    const a = await createCustomer(admin, base, meta);
    const b = await createCustomer(admin, { ...base, name: "Karim Traders", type: "WHOLESALE", defaultTier: "WHOLESALE", mobile: "01812345678" }, meta);
    expect(a.code).toBe("C00001");
    expect(b.code).toBe("C00002");
    await expect(createCustomer(admin, { ...base, name: "rahim store" }, meta)).rejects.toThrow(/already exists/);
    await expect(createCustomer(admin, { ...base, mobile: "12345" }, meta)).rejects.toThrow(/mobile/i);
    await expect(createCustomer(admin, { ...base, creditLimit: "-5" }, meta)).rejects.toThrow();
    const u = await updateCustomer(admin, a.id, { ...base, creditLimit: "8000", area: "Mirpur" }, meta);
    expect(u.creditLimit.toString()).toBe("8000");
    const logs = await prisma.auditLog.findMany({ where: { entity: "Customer", entityId: a.id }, orderBy: { createdAt: "asc" } });
    expect(logs.map((l) => l.action)).toEqual(["CREATE", "UPDATE"]);
    expect((logs[1].before as { creditLimit: string }).creditLimit).toBe("5000");
  });

  it("deactivates and reactivates; inactive customers are not offered on new documents", async () => {
    const a = await createCustomer(admin, base, meta);
    await setCustomerStatus(admin, a.id, "INACTIVE", meta);
    expect((await customerOptions()).find((o) => o.id === a.id)).toBeUndefined();
    await setCustomerStatus(admin, a.id, "ACTIVE", meta);
    expect((await customerOptions()).find((o) => o.id === a.id)).toBeDefined();
    const acts = (await prisma.auditLog.findMany({ where: { entity: "Customer", entityId: a.id }, orderBy: { createdAt: "asc" } })).map((l) => l.action);
    expect(acts).toEqual(["CREATE", "DEACTIVATE", "ACTIVATE"]);
  });

  it("customers:DELETE deactivates; customers:EDIT alone cannot", async () => {
    const a = await createCustomer(admin, base, meta);
    const sm = await userWithRole("SALES_MANAGER"); // customers VIEW/CREATE/EDIT, no DELETE
    const r = await call(customerDelete, `/api/v1/customers/${a.id}`, sm, { method: "DELETE", params: { id: a.id } });
    expect(r.status).toBe(403);
    const rep = await userWithRole("SALES_REPRESENTATIVE"); // customers VIEW/CREATE only
    const r2 = await call(customerPatch, `/api/v1/customers/${a.id}`, rep, { method: "PATCH", params: { id: a.id }, body: { ...base, creditLimit: "999999" } });
    expect(r2.status).toBe(403);
    const r3 = await call(customersPost, "/api/v1/customers", rep, { method: "POST", body: { ...base, name: "Field Customer", mobile: "01912345678" } });
    expect(r3.status).toBe(200);
  });

  it("special prices are set, changed and removed with an audit trail", async () => {
    const a = await createCustomer(admin, base, meta);
    const p = await makeProduct({ name: "Soap" });
    await setSpecialPrice(admin, a.id, { productId: p.id, price: "95.50", validFrom: "2026-12-01", validTo: "2026-12-31" }, meta);
    await setSpecialPrice(admin, a.id, { productId: p.id, price: "94.00" }, meta);
    await expect(setSpecialPrice(admin, a.id, { productId: p.id, price: "90", validFrom: "2026-12-31", validTo: "2026-12-01" }, meta)).rejects.toThrow(/Valid-to/);
    expect((await listSpecialPrices(a.id))[0].price).toBe("94");
    await removeSpecialPrice(admin, a.id, p.id, meta);
    expect(await listSpecialPrices(a.id)).toHaveLength(0);
    const acts = (await prisma.auditLog.findMany({ where: { entity: "Customer", entityId: a.id }, orderBy: { createdAt: "asc" } })).map((l) => l.action);
    expect(acts).toEqual(["CREATE", "CREATE_SPECIAL_PRICE", "UPDATE_SPECIAL_PRICE", "DELETE_SPECIAL_PRICE"]);
  });

  it("due list starts empty", async () => {
    await createCustomer(admin, base, meta);
    expect((await dueList()).rows).toEqual([]);
  });
});

describe("Walk-in Customer (decision Q6)", () => {
  it("cannot be given credit, another type or be deactivated through the service or the API", async () => {
    const w = await walkIn();
    await expect(updateCustomer(admin, w.id, { name: "Walk-in", creditLimit: "1000" }, meta)).rejects.toThrow(/cash-only/);
    await expect(updateCustomer(admin, w.id, { name: "Walk-in", type: "WHOLESALE" }, meta)).rejects.toThrow(/cash-only/);
    await expect(setCustomerStatus(admin, w.id, "INACTIVE", meta)).rejects.toThrow(/cash-only/);
    const sa = await superAdmin();
    const r = await call(customerDelete, `/api/v1/customers/${w.id}`, sa, { method: "DELETE", params: { id: w.id } });
    expect(r.status).toBe(422);
    const r2 = await call(customerPatch, `/api/v1/customers/${w.id}`, sa, { method: "PATCH", params: { id: w.id }, body: { name: "Walk-in", creditLimit: "500" } });
    expect(r2.status).toBe(422);
    // descriptive fields can change
    const u = await updateCustomer(admin, w.id, { name: "Walk-in Customer (Counter)", area: "Shop" }, meta);
    expect(u.name).toBe("Walk-in Customer (Counter)");
    expect(u.creditLimit.toString()).toBe("0");
  });

  it("is protected by the database even for direct SQL", async () => {
    const w = await walkIn();
    await expect(prisma.customer.update({ where: { id: w.id }, data: { creditLimit: "100" } })).rejects.toThrow(/cust_walkin_cash_only/);
    await expect(prisma.customer.update({ where: { id: w.id }, data: { status: "INACTIVE" } })).rejects.toThrow(/cust_walkin_cash_only/);
    await expect(prisma.customer.update({ where: { id: w.id }, data: { isWalkIn: false } })).rejects.toThrow(/DMS_WALKIN/);
    await expect(ownerDb.customer.delete({ where: { id: w.id } })).rejects.toThrow(/DMS_WALKIN/);
    const other = await createCustomer(admin, base, meta);
    await expect(prisma.customer.update({ where: { id: other.id }, data: { isWalkIn: true } })).rejects.toThrow(/DMS_WALKIN/);
  });
});

describe("SR/DSR list (decision Q2)", () => {
  it("creates SR and DSR records with codes and a linked staff record", async () => {
    const sr = await createRep(admin, { name: "Test Rep", type: "SR", mobile: "01711111111" }, meta);
    const dsr = await createRep(admin, { name: "Jamal", type: "DSR", mobile: "01722222222" }, meta);
    expect(sr.code).toBe("SR00001");
    expect(dsr.code).toBe("DSR00002");
    const rep = await prisma.salesRepresentative.findUniqueOrThrow({ where: { id: sr.id }, include: { employee: true } });
    expect(rep.employee).toMatchObject({ name: "Test Rep", mobile: "01711111111", designation: "Sales Representative", code: "EMP00001" });
    await expect(createRep(admin, { name: "Other", type: "SR", mobile: "01711111111" }, meta)).rejects.toThrow(/already uses this mobile/);
    await expect(createRep(admin, { name: "Other", type: "XX", mobile: "01733333333" }, meta)).rejects.toThrow();
  });

  it("deactivates and reactivates (audited); inactive SR/DSRs cannot be picked on new documents", async () => {
    const sr = await createRep(admin, { name: "Test Rep", type: "SR", mobile: "01711111111" }, meta);
    await updateRep(admin, sr.id, { name: "Test Rep", type: "SR", mobile: "01711111111", status: "INACTIVE", exitDate: "2026-12-15" }, meta); // P2: an exit date (Phase 5 Step 6b)
    expect((await repOptions()).map((r) => r.id)).not.toContain(sr.id);
    expect((await repOptions([sr.id])).map((r) => r.id)).toContain(sr.id); // kept on old documents
    await expect(assertRepUsable(prisma, sr.id)).rejects.toThrow(/inactive/);
    await expect(assertRepUsable(prisma, sr.id, sr.id)).resolves.toBeUndefined();
    await updateRep(admin, sr.id, { name: "Test Rep Renamed", type: "DSR", mobile: "01711111111", status: "ACTIVE" }, meta);
    const acts = (await prisma.auditLog.findMany({ where: { entity: "SalesRepresentative", entityId: sr.id }, orderBy: { createdAt: "asc" } })).map((l) => l.action);
    expect(acts).toEqual(["CREATE", "DEACTIVATE", "ACTIVATE"]);
  });

  it("enforces sr permissions; document entry users may list active SR/DSRs", async () => {
    const acc = await userWithRole("ACCOUNTANT"); // sr VIEW but no CREATE
    expect((await call(srPost, "/api/v1/sr", acc, { method: "POST", body: { name: "X", type: "SR", mobile: "01799999999" } })).status).toBe(403);
    const deo = await userWithRole("DATA_ENTRY_OPERATOR"); // no sr permission, but enters invoices
    expect((await call(srOptions, "/api/v1/sr/options", deo)).status).toBe(200);
  });
});
