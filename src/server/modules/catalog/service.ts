import "server-only";
import { prisma, withTx, Prisma, type Db } from "../../db";
import { AppError, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { brandSchema, categorySchema, productSchema, unitSchema, type ProductInput } from "@/lib/validation/catalog";

type Meta = { ip?: string | null; requestId?: string | null };
const ci = "insensitive" as const;

/** Next free code from a Postgres sequence (P00001 …), skipping codes typed in by hand. */
export async function nextCode(db: Db, seq: "product_code_seq" | "supplier_code_seq" | "customer_code_seq" | "rep_code_seq" | "employee_code_seq", prefix: string, exists: (code: string) => Promise<boolean>) {
  for (let i = 0; i < 1000; i++) {
    const [{ n }] = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT nextval('"${seq}"') AS n`);
    const code = `${prefix}${String(n).padStart(5, "0")}`;
    if (!(await exists(code))) return code;
  }
  throw new AppError("INTERNAL", "Could not generate a free code");
}

function fieldError(field: string, message: string) {
  return new AppError("VALIDATION_ERROR", message, { fieldErrors: { [field]: [message] } });
}

/** Turn "in use" foreign-key failures into a helpful message. */
async function deleteOrExplain(what: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    if ((e as { code?: string }).code === "P2003") throw rule(`This ${what} is in use and cannot be deleted. Set it to Inactive instead.`);
    throw e;
  }
}

// ───────────────────────────── Categories ─────────────────────────────

export async function listCategories() {
  const rows = await prisma.productCategory.findMany({
    orderBy: [{ name: "asc" }],
    include: { _count: { select: { products: true, subProducts: true, children: true } } },
  });
  const parents = rows.filter((r) => !r.parentId);
  return parents.map((p) => ({ ...p, children: rows.filter((c) => c.parentId === p.id) }));
}

async function assertParent(db: Db, parentId: string | null, selfId?: string) {
  if (!parentId) return;
  if (parentId === selfId) throw fieldError("parentId", "A category cannot be its own parent");
  const parent = await db.productCategory.findUnique({ where: { id: parentId } });
  if (!parent) throw fieldError("parentId", "Parent category not found");
  if (parent.parentId) throw fieldError("parentId", "Subcategories can only be placed under a main category (two levels)");
}

async function assertUniqueCategory(db: Db, name: string, parentId: string | null, selfId?: string) {
  const dup = await db.productCategory.findFirst({ where: { name: { equals: name, mode: ci }, parentId, ...(selfId ? { NOT: { id: selfId } } : {}) } });
  if (dup) throw fieldError("name", parentId ? "A subcategory with this name already exists here" : "A category with this name already exists");
}

export async function createCategory(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(categorySchema, raw);
  return withTx(async (tx) => {
    await assertParent(tx, v.parentId);
    await assertUniqueCategory(tx, v.name, v.parentId);
    const c = await tx.productCategory.create({ data: v });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "ProductCategory", entityId: c.id, after: c, ...meta });
    return c;
  });
}

export async function updateCategory(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(categorySchema, raw);
  return withTx(async (tx) => {
    const before = await tx.productCategory.findUnique({ where: { id }, include: { _count: { select: { children: true } } } });
    if (!before) throw notFound("Category");
    if (v.parentId && before._count.children > 0) throw fieldError("parentId", "This category has subcategories, so it must stay a main category");
    await assertParent(tx, v.parentId, id);
    await assertUniqueCategory(tx, v.name, v.parentId, id);
    if (before.parentId !== v.parentId && v.parentId) {
      const used = await tx.product.count({ where: { categoryId: id } });
      if (used) throw fieldError("parentId", "Products use this as their main category; it cannot become a subcategory");
    }
    const after = await tx.productCategory.update({ where: { id }, data: v });
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "ProductCategory", entityId: id, before, after, ...meta });
    return after;
  });
}

export async function deleteCategory(actor: AuthContext, id: string, meta: Meta) {
  const before = await prisma.productCategory.findUnique({ where: { id }, include: { _count: { select: { children: true } } } });
  if (!before) throw notFound("Category");
  if (before._count.children) throw rule("Delete or move its subcategories first");
  await deleteOrExplain("category", () => withTx(async (tx) => {
    await tx.productCategory.delete({ where: { id } });
    await audit(tx, { userId: actor.user.id, action: "DELETE", entity: "ProductCategory", entityId: id, before, ...meta });
  }));
  return { id };
}

// ───────────────────────────── Brands ─────────────────────────────

export async function listBrands() {
  return prisma.brand.findMany({ orderBy: { name: "asc" }, include: { _count: { select: { products: true } } } });
}

async function assertUniqueBrand(db: Db, name: string, selfId?: string) {
  const dup = await db.brand.findFirst({ where: { name: { equals: name, mode: ci }, ...(selfId ? { NOT: { id: selfId } } : {}) } });
  if (dup) throw fieldError("name", "A brand with this name already exists");
}

export async function createBrand(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(brandSchema, raw);
  return withTx(async (tx) => {
    await assertUniqueBrand(tx, v.name);
    const b = await tx.brand.create({ data: v });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "Brand", entityId: b.id, after: b, ...meta });
    return b;
  });
}

export async function updateBrand(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(brandSchema, raw);
  return withTx(async (tx) => {
    const before = await tx.brand.findUnique({ where: { id } });
    if (!before) throw notFound("Brand");
    await assertUniqueBrand(tx, v.name, id);
    const after = await tx.brand.update({ where: { id }, data: v });
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "Brand", entityId: id, before, after, ...meta });
    return after;
  });
}

export async function deleteBrand(actor: AuthContext, id: string, meta: Meta) {
  const before = await prisma.brand.findUnique({ where: { id } });
  if (!before) throw notFound("Brand");
  await deleteOrExplain("brand", () => withTx(async (tx) => {
    await tx.brand.delete({ where: { id } });
    await audit(tx, { userId: actor.user.id, action: "DELETE", entity: "Brand", entityId: id, before, ...meta });
  }));
  return { id };
}

// ───────────────────────────── Units ─────────────────────────────

export async function listUnits() {
  return prisma.unit.findMany({ orderBy: { name: "asc" }, include: { _count: { select: { products: true } } } });
}

async function assertUniqueUnit(db: Db, name: string, shortName: string, selfId?: string) {
  const not = selfId ? { NOT: { id: selfId } } : {};
  if (await db.unit.findFirst({ where: { name: { equals: name, mode: ci }, ...not } })) throw fieldError("name", "A unit with this name already exists");
  if (await db.unit.findFirst({ where: { shortName: { equals: shortName, mode: ci }, ...not } })) throw fieldError("shortName", "A unit with this short name already exists");
}

export async function createUnit(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(unitSchema, raw);
  return withTx(async (tx) => {
    await assertUniqueUnit(tx, v.name, v.shortName);
    const u = await tx.unit.create({ data: v });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "Unit", entityId: u.id, after: u, ...meta });
    return u;
  });
}

export async function updateUnit(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(unitSchema, raw);
  return withTx(async (tx) => {
    const before = await tx.unit.findUnique({ where: { id } });
    if (!before) throw notFound("Unit");
    await assertUniqueUnit(tx, v.name, v.shortName, id);
    if (before.allowDecimal && !v.allowDecimal) {
      // Switching to whole numbers is only safe if no product of this unit holds a fractional quantity.
      const frac = await tx.$queryRaw<{ n: bigint }[]>`
        SELECT COUNT(*) AS n FROM "inventory" i JOIN "products" p ON p."id" = i."productId"
        WHERE p."unitId" = ${id} AND i."qtyOnHand" <> TRUNC(i."qtyOnHand")`;
      if (Number(frac[0].n) > 0) throw fieldError("allowDecimal", "Some products of this unit hold fractional stock; whole numbers cannot be enforced");
    }
    const after = await tx.unit.update({ where: { id }, data: v });
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "Unit", entityId: id, before, after, ...meta });
    return after;
  });
}

export async function deleteUnit(actor: AuthContext, id: string, meta: Meta) {
  const before = await prisma.unit.findUnique({ where: { id } });
  if (!before) throw notFound("Unit");
  await deleteOrExplain("unit", () => withTx(async (tx) => {
    await tx.unit.delete({ where: { id } });
    await audit(tx, { userId: actor.user.id, action: "DELETE", entity: "Unit", entityId: id, before, ...meta });
  }));
  return { id };
}

// ───────────────────────────── Products ─────────────────────────────

const PRODUCT_SORTS = { name: "name", code: "code", createdAt: "createdAt", retailPrice: "retailPrice", wholesalePrice: "wholesalePrice" } as const;

export type ProductFilter = ListQuery & { categoryId?: string; brandId?: string; status?: string; lowStock?: string };

export async function listProducts(q: ProductFilter) {
  const where: Prisma.ProductWhereInput = {
    ...(q.search ? { OR: [
      { name: { contains: q.search, mode: ci } }, { code: { contains: q.search, mode: ci } },
      { sku: { contains: q.search, mode: ci } }, { barcode: { equals: q.search } },
    ] } : {}),
    ...(q.categoryId ? { OR: [{ categoryId: q.categoryId }, { subcategoryId: q.categoryId }] } : {}),
    ...(q.brandId ? { brandId: q.brandId } : {}),
    ...(q.status === "ACTIVE" || q.status === "INACTIVE" ? { status: q.status } : {}),
  };
  if (q.lowStock === "1") {
    const low = await prisma.$queryRaw<{ id: string }[]>`
      SELECT p."id" FROM "products" p LEFT JOIN "inventory" i ON i."productId" = p."id"
      WHERE p."status" = 'ACTIVE' GROUP BY p."id", p."minStock"
      HAVING COALESCE(SUM(i."qtyOnHand"), 0) <= p."minStock" AND p."minStock" > 0`;
    where.id = { in: low.map((r) => r.id) };
  }
  const sort = PRODUCT_SORTS[(q.sort ?? "name") as keyof typeof PRODUCT_SORTS] ?? "name";
  const [rows, total] = await Promise.all([
    prisma.product.findMany({
      where,
      include: { category: { select: { name: true } }, subcategory: { select: { name: true } }, brand: { select: { name: true } }, unit: { select: { shortName: true, allowDecimal: true } }, inventory: { select: { qtyOnHand: true, avgCost: true } } },
      orderBy: { [sort]: q.sort ? q.dir : "asc" },
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
    prisma.product.count({ where }),
  ]);
  return {
    rows: rows.map(({ inventory, ...p }) => {
      const stock = inventory.reduce((a, i) => a.plus(i.qtyOnHand), new Prisma.Decimal(0));
      return { ...p, stock: stock.toString(), avgCost: (inventory[0]?.avgCost ?? new Prisma.Decimal(0)).toString(), isLow: p.minStock.gt(0) && stock.lte(p.minStock) };
    }),
    total,
  };
}

export async function getProduct(id: string) {
  const p = await prisma.product.findUnique({
    where: { id },
    include: { category: true, subcategory: true, brand: true, unit: true, inventory: { include: { warehouse: { select: { name: true } } } } },
  });
  if (!p) throw notFound("Product");
  return p;
}

/** Resolve and check references; returns the normalised product data. */
async function productData(db: Db, v: ProductInput, selfId?: string) {
  const [cat, unit] = await Promise.all([db.productCategory.findUnique({ where: { id: v.categoryId } }), db.unit.findUnique({ where: { id: v.unitId } })]);
  if (!cat || cat.parentId) throw fieldError("categoryId", "Select a main category");
  if (!unit) throw fieldError("unitId", "Select a unit");
  if (v.subcategoryId) {
    const sub = await db.productCategory.findUnique({ where: { id: v.subcategoryId } });
    if (!sub || sub.parentId !== v.categoryId) throw fieldError("subcategoryId", "The subcategory must belong to the selected category");
  }
  if (v.brandId && !(await db.brand.findUnique({ where: { id: v.brandId } }))) throw fieldError("brandId", "Brand not found");
  const not = selfId ? { NOT: { id: selfId } } : {};
  if (v.code && (await db.product.findFirst({ where: { code: v.code, ...not } }))) throw fieldError("code", "Another product already uses this code");
  if (v.sku && (await db.product.findFirst({ where: { sku: v.sku, ...not } }))) throw fieldError("sku", "Another product already uses this SKU");
  if (v.barcode && (await db.product.findFirst({ where: { barcode: v.barcode, ...not } }))) throw fieldError("barcode", "Another product already uses this barcode");
  if (!unit.allowDecimal && !/^\d+(\.0+)?$/.test(v.minStock)) throw fieldError("minStock", `${unit.name} is counted in whole numbers`);
  const dupName = await db.product.findFirst({ where: { name: { equals: v.name, mode: ci }, ...not } });
  if (dupName) throw fieldError("name", `A product named "${dupName.name}" already exists (${dupName.code})`);
  return v;
}

export async function createProduct(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(productSchema, raw);
  return withTx(async (tx) => {
    const data = await productData(tx, v);
    const code = data.code ?? (await nextCode(tx, "product_code_seq", "P", async (c) => !!(await tx.product.findUnique({ where: { code: c } }))));
    const p = await tx.product.create({ data: { ...data, code } });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "Product", entityId: p.id, after: p, ...meta });
    return p;
  });
}

export async function updateProduct(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(productSchema, raw);
  return withTx(async (tx) => {
    const before = await tx.product.findUnique({ where: { id } });
    if (!before) throw notFound("Product");
    const data = await productData(tx, v, id);
    if (data.unitId !== before.unitId) {
      const moved = await tx.stockMovement.count({ where: { productId: id } });
      if (moved) throw fieldError("unitId", "The unit cannot change after stock has moved; it would change the meaning of every past quantity");
    }
    const after = await tx.product.update({ where: { id }, data: { ...data, code: data.code ?? before.code } });
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "Product", entityId: id, before, after, ...meta });
    return after;
  });
}

export async function deleteProduct(actor: AuthContext, id: string, meta: Meta) {
  const before = await prisma.product.findUnique({ where: { id } });
  if (!before) throw notFound("Product");
  const moved = await prisma.stockMovement.count({ where: { productId: id } });
  if (moved) throw rule("This product has stock history and cannot be deleted. Set it to Inactive instead.");
  await deleteOrExplain("product", () => withTx(async (tx) => {
    await tx.product.delete({ where: { id } });
    await audit(tx, { userId: actor.user.id, action: "DELETE", entity: "Product", entityId: id, before, ...meta });
  }));
  return { id };
}

/** Light list for pickers (documents, imports). */
export async function productOptions(search?: string, take = 20) {
  const rows = await prisma.product.findMany({
    where: { status: "ACTIVE", ...(search ? { OR: [{ name: { contains: search, mode: ci } }, { code: { contains: search, mode: ci } }, { barcode: search }, { sku: { contains: search, mode: ci } }] } : {}) },
    select: { id: true, code: true, name: true, purchasePrice: true, unit: { select: { shortName: true, allowDecimal: true } }, inventory: { select: { qtyOnHand: true, avgCost: true } } },
    orderBy: { name: "asc" },
    take,
  });
  return rows.map(({ inventory, ...p }) => ({
    ...p, purchasePrice: p.purchasePrice.toString(),
    stock: inventory.reduce((a, i) => a.plus(i.qtyOnHand), new Prisma.Decimal(0)).toString(),
    avgCost: (inventory[0]?.avgCost ?? 0).toString(),
  }));
}
