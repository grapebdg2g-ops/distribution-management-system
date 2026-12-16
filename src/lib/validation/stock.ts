import { z } from "zod";
import { costInput, decimalStr, id, isoDate, optionalId, optionalText } from "./common";

export const ADJUSTMENT_REASONS = {
  DAMAGE: "Damaged",
  EXPIRY: "Expired",
  LOSS: "Lost / missing",
  FOUND: "Found",
  CORRECTION: "Correction",
  PHYSICAL_COUNT: "Physical count",
  OTHER: "Other",
} as const;
export type AdjustmentReasonKey = keyof typeof ADJUSTMENT_REASONS;
/** Reasons that can only remove stock. */
export const OUT_ONLY_REASONS: AdjustmentReasonKey[] = ["DAMAGE", "EXPIRY", "LOSS"];

/** Signed quantity with up to 3 decimals, never zero. */
const signedQty = z.preprocess(
  (s) => (typeof s === "number" ? String(s) : typeof s === "string" ? s.trim().replace(/,/g, "") : s),
  z.string({ error: "Quantity is required" })
    .regex(/^-?\d{1,12}(\.\d{1,3})?$/, "Quantity: enter a number with up to 3 decimals (negative to remove stock)")
    .refine((v) => Number(v) !== 0, "Quantity cannot be zero"),
);

export const adjustmentItemSchema = z.object({
  productId: id("a product"),
  qty: signedQty,
  unitCost: z.union([z.literal(""), z.null(), costInput("Unit cost")]).optional().transform((v) => (v ? v : null)),
  note: optionalText(200),
});

export const adjustmentSchema = z.object({
  date: isoDate,
  reason: z.enum(Object.keys(ADJUSTMENT_REASONS) as [AdjustmentReasonKey, ...AdjustmentReasonKey[]], { error: "Select a reason" }),
  note: optionalText(500),
  items: z.array(adjustmentItemSchema).min(1, "Add at least one product").max(300),
}).superRefine((v, ctx) => {
  const seen = new Set<string>();
  v.items.forEach((it, i) => {
    if (seen.has(it.productId)) ctx.addIssue({ code: "custom", path: ["items", i, "productId"], message: "This product is already listed" });
    seen.add(it.productId);
    const gain = Number(it.qty) > 0;
    if (gain && OUT_ONLY_REASONS.includes(v.reason)) ctx.addIssue({ code: "custom", path: ["items", i, "qty"], message: `"${ADJUSTMENT_REASONS[v.reason]}" can only remove stock: enter a negative quantity` });
    if (gain && !it.unitCost) ctx.addIssue({ code: "custom", path: ["items", i, "unitCost"], message: "Unit cost is required for stock added" });
    if (gain && it.unitCost && Number(it.unitCost) <= 0) ctx.addIssue({ code: "custom", path: ["items", i, "unitCost"], message: "Unit cost must be greater than zero" });
  });
});
export type AdjustmentInput = z.infer<typeof adjustmentSchema>;

export const decisionSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  note: optionalText(300),
});

/** Stock count sheet (plan §1.8): which products to count. */
export const countCreateSchema = z.object({
  date: isoDate,
  note: optionalText(500),
  categoryId: optionalId,
  /** Empty or omitted: every active product (of the category, if given). */
  productIds: z.array(z.string().trim().min(1).max(40)).max(2000).optional(),
});

/** Counted quantities entered from the shelf. */
export const countUpdateSchema = z.object({
  note: optionalText(500),
  items: z.array(z.object({ productId: z.string().trim().min(1).max(40), countedQty: decimalStr("Counted quantity", 3) })).min(1).max(2000),
});
