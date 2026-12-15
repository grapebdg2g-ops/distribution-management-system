import { z } from "zod";
import { costInput, decimalStr, id, moneyInput, optionalCode, optionalId, optionalText, requiredText, statusField } from "./common";

export const categorySchema = z.object({
  name: requiredText("Name", 80),
  parentId: optionalId, // set = subcategory
  status: statusField.default("ACTIVE"),
});

export const brandSchema = z.object({
  name: requiredText("Name", 80),
  status: statusField.default("ACTIVE"),
});

export const unitSchema = z.object({
  name: requiredText("Name", 40),
  shortName: requiredText("Short name", 12),
  allowDecimal: z.boolean().default(false),
  status: statusField.default("ACTIVE"),
});

const optionalBarcode = z.string().trim().max(64).regex(/^[A-Za-z0-9-]*$/, "Letters, numbers and dashes only").optional().nullable().transform((v) => v || null);

export const productSchema = z.object({
  code: optionalCode,
  sku: optionalCode,
  barcode: optionalBarcode,
  name: requiredText("Product name", 150),
  description: optionalText(1000),
  categoryId: id("a category"),
  subcategoryId: optionalId,
  brandId: optionalId,
  unitId: id("a unit"),
  purchasePrice: costInput("Purchase price"),
  wholesalePrice: moneyInput("Wholesale price"),
  retailPrice: moneyInput("Retail price"),
  minStock: decimalStr("Minimum stock", 3),
  status: statusField.default("ACTIVE"),
});
export type ProductInput = z.infer<typeof productSchema>;

export const warehouseSchema = z.object({
  name: requiredText("Name", 80),
  address: optionalText(300),
});
