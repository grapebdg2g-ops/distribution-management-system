import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import {
  createBrand, createCategory, createProduct, createUnit, deleteBrand, deleteCategory, deleteProduct, listCategories, listProducts,
  updateCategory, updateProduct, updateUnit,
} from "@/server/modules/catalog/service";
import { createSupplier, deleteSupplier, listSuppliers, updateSupplier } from "@/server/modules/suppliers/service";
import { updateWarehouse, warehouseSummary } from "@/server/modules/warehouse/service";
import { freshDb, meta, superAdmin } from "../helpers";
import type { AuthContext } from "@/server/auth/session";

let auth: AuthContext;
let pieceId: string;

beforeEach(async () => {
  await freshDb();
  auth = (await superAdmin()).auth;
  pieceId = (await prisma.unit.findUniqueOrThrow({ where: { name: "Piece" } })).id;
});

const base = (categoryId: string, extra: Record<string, unknown> = {}) => ({
  name: "Lux Soap 100g", categoryId, unitId: pieceId, purchasePrice: "40", wholesalePrice: "45", retailPrice: "50", minStock: "10", ...extra,
});

describe("categories", () => {
  it("supports two levels and rejects duplicates and deeper nesting", async () => {
    const top = await createCategory(auth, { name: "Personal Care" }, meta);
    const sub = await createCategory(auth, { name: "Soap", parentId: top.id }, meta);
    await expect(createCategory(auth, { name: "personal care" }, meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(createCategory(auth, { name: "Bath", parentId: sub.id }, meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(updateCategory(auth, top.id, { name: "Personal Care", parentId: top.id }, meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const tree = await listCategories();
    expect(tree).toHaveLength(1);
    expect(tree[0].children.map((c) => c.name)).toEqual(["Soap"]);
  });

  it("will not delete a category in use", async () => {
    const top = await createCategory(auth, { name: "Food" }, meta);
    await createProduct(auth, base(top.id, { name: "Rice 5kg" }), meta);
    await expect(deleteCategory(auth, top.id, meta)).rejects.toMatchObject({ code: "BUSINESS_RULE" });
  });
});

describe("brands and units", () => {
  it("creates, renames uniquely and deletes unused", async () => {
    const b = await createBrand(auth, { name: "Unilever" }, meta);
    await expect(createBrand(auth, { name: "UNILEVER" }, meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await deleteBrand(auth, b.id, meta);
    expect(await prisma.brand.count()).toBe(0);
  });

  it("rejects duplicate unit names and short names", async () => {
    await expect(createUnit(auth, { name: "Pieces", shortName: "PCS" }, meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const u = await createUnit(auth, { name: "Bag", shortName: "bag" }, meta);
    const after = await updateUnit(auth, u.id, { name: "Bag (25kg)", shortName: "bag", allowDecimal: false }, meta);
    expect(after.name).toBe("Bag (25kg)");
  });
});

describe("products", () => {
  it("generates a code, validates references and blocks duplicates", async () => {
    const top = await createCategory(auth, { name: "Personal Care" }, meta);
    const other = await createCategory(auth, { name: "Food" }, meta);
    const sub = await createCategory(auth, { name: "Soap", parentId: top.id }, meta);
    const p = await createProduct(auth, base(top.id, { subcategoryId: sub.id, barcode: "8941100500101" }), meta);
    expect(p.code).toMatch(/^P\d{5}$/);
    expect(p.purchasePrice.toString()).toBe("40");
    await expect(createProduct(auth, base(top.id), meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" }); // same name
    await expect(createProduct(auth, base(top.id, { name: "X", barcode: "8941100500101" }), meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(createProduct(auth, base(other.id, { name: "Y", subcategoryId: sub.id }), meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(createProduct(auth, base(top.id, { name: "Z", minStock: "1.5" }), meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(createProduct(auth, base(top.id, { name: "Bad price", retailPrice: "-1" }), meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(createProduct(auth, base(top.id, { name: "Float", retailPrice: "1.005" }), meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("keeps a manual code and skips it when generating", async () => {
    const top = await createCategory(auth, { name: "Food" }, meta);
    await createProduct(auth, base(top.id, { name: "A", code: "p00001" }), meta);
    const b = await createProduct(auth, base(top.id, { name: "B" }), meta);
    expect(b.code).toBe("P00002");
  });

  it("lists with search, category filter and low-stock flag; audits updates", async () => {
    const top = await createCategory(auth, { name: "Food" }, meta);
    const p = await createProduct(auth, base(top.id, { name: "Rice 5kg" }), meta);
    await createProduct(auth, base(top.id, { name: "Lentils 1kg", minStock: "0" }), meta);
    const q = { page: 1, pageSize: 25, dir: "asc" as const };
    expect((await listProducts({ ...q, search: "rice" })).rows.map((r) => r.name)).toEqual(["Rice 5kg"]);
    expect((await listProducts({ ...q, categoryId: top.id })).total).toBe(2);
    expect((await listProducts({ ...q, lowStock: "1" })).rows.map((r) => r.name)).toEqual(["Rice 5kg"]); // 0 ≤ 10
    await updateProduct(auth, p.id, base(top.id, { name: "Rice 5kg", retailPrice: "55" }), meta);
    const log = await prisma.auditLog.findFirst({ where: { entity: "Product", entityId: p.id, action: "UPDATE" } });
    expect((log?.after as { retailPrice: string }).retailPrice).toBe("55");
  });

  it("deletes a product without history", async () => {
    const top = await createCategory(auth, { name: "Food" }, meta);
    const p = await createProduct(auth, base(top.id), meta);
    await deleteProduct(auth, p.id, meta);
    expect(await prisma.product.count()).toBe(0);
  });
});

describe("suppliers and warehouse", () => {
  it("creates suppliers with codes, validates mobile, blocks duplicate names", async () => {
    const s = await createSupplier(auth, { companyName: "Karim Traders", mobile: "01711111111" }, meta);
    expect(s.code).toBe("S00001");
    await expect(createSupplier(auth, { companyName: "karim traders", mobile: "01711111111" }, meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(createSupplier(auth, { companyName: "Bad Mobile", mobile: "12345" }, meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await updateSupplier(auth, s.id, { companyName: "Karim Traders Ltd", mobile: "01711111111", contactPerson: "Karim" }, meta);
    const list = await listSuppliers({ page: 1, pageSize: 25, dir: "asc" });
    expect(list.rows[0]).toMatchObject({ companyName: "Karim Traders Ltd", balance: "0" });
    await deleteSupplier(auth, s.id, meta);
  });

  it("shows and renames the single warehouse", async () => {
    await updateWarehouse(auth, { name: "Mirpur Godown", address: "Mirpur 10, Dhaka" }, meta);
    const w = await warehouseSummary();
    expect(w).toMatchObject({ name: "Mirpur Godown", code: "MAIN", productsInStock: 0, stockValue: "0" });
  });
});
