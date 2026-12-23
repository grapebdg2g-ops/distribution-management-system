/**
 * Phase 4 Step 11 (owner's approval of 16-12-2026): database guards for posted Phase 2 documents
 * (migration 20261219001000_phase4_document_guards). Every attack here is plain SQL, as someone with
 * direct database access would send it, bypassing the application. The application's own workflows
 * (drafts, posting, approvals, reversals) must keep working.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { ownerDb } from "../owner-db";
import { createPurchase, postPurchase, recordSupplierPayment, reversePurchase, reverseSupplierPayment, updatePurchase, deletePurchase } from "@/server/modules/purchases/service";
import { createPurchaseReturn, postPurchaseReturn } from "@/server/modules/purchases/returns";
import { createAdjustment, decideAdjustment, submitAdjustment, updateAdjustment, deleteAdjustment } from "@/server/modules/stock/service";
import { createCount, submitCount, updateCount } from "@/server/modules/stock/counts";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, fundAccount, makeProduct, meta, superAdmin, TODAY, userWithRole } from "../helpers";
import type { AuthContext } from "@/server/auth/session";

let admin: AuthContext;
let maker: AuthContext;
let s1: string;
let s2: string;
let cashId: string;
let soap: { id: string };
let rice: { id: string };
const ids = {} as Record<
  "posted" | "posted2" | "s2Purchase" | "draft" | "payment" | "ret" | "adj" | "draftAdj" | "count" | "countNoVar" | "draftCount", string
>;

const sql = (q: string, ...v: unknown[]) => ownerDb.$executeRawUnsafe(q, ...v);
const refused = (q: string, re: RegExp, ...v: unknown[]) => expect(sql(q, ...v)).rejects.toThrow(re);
const one = async <T,>(q: string, ...v: unknown[]) => (await prisma.$queryRawUnsafe<T[]>(q, ...v))[0];
const IMM = /DMS_IMMUTABLE/;

beforeAll(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  maker = (await userWithRole("DATA_ENTRY_OPERATOR")).auth;
  s1 = (await prisma.supplier.create({ data: { code: "S1", companyName: "Karim Traders", mobile: "01711111111" } })).id;
  s2 = (await prisma.supplier.create({ data: { code: "S2", companyName: "Rahim Stores", mobile: "01722222222" } })).id;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cashId, "100000");
  soap = await makeProduct({ name: "Soap" });
  rice = await makeProduct({ name: "Rice" });

  const buy = async (supplierId: string, productId: string, date: string, costs: { description: string; amount: string }[] = []) => {
    const p = await createPurchase(admin, { date, supplierId, items: [{ productId, qty: "10", rate: "50" }], costs }, meta);
    await postPurchase(admin, p.id, {}, meta);
    return p.id;
  };
  ids.posted = await buy(s1, soap.id, "2026-12-01", [{ description: "Transport", amount: "100" }]);
  ids.s2Purchase = await buy(s2, rice.id, "2026-12-01");
  ids.payment = (await recordSupplierPayment(admin, { supplierId: s1, date: "2026-12-02", moneyAccountId: cashId, amount: "100", purchaseId: ids.posted }, meta)).id;
  const line = await prisma.purchaseItem.findFirstOrThrow({ where: { purchaseId: ids.posted } });
  ids.ret = (await createPurchaseReturn(admin, { purchaseId: ids.posted, date: "2026-12-03", reason: "Damaged", items: [{ purchaseItemId: line.id, qty: "1" }] }, meta)).id;
  await postPurchaseReturn(admin, ids.ret, meta);

  ids.adj = (await createAdjustment(maker, { date: "2026-12-04", reason: "CORRECTION", items: [{ productId: soap.id, qty: "-1" }] }, meta)).id;
  await submitAdjustment(maker, ids.adj, meta);
  await decideAdjustment(admin, ids.adj, "APPROVED", null, meta);
  ids.draftAdj = (await createAdjustment(maker, { date: "2026-12-04", reason: "CORRECTION", items: [{ productId: soap.id, qty: "-1" }] }, meta)).id;

  const c = await createCount(maker, { date: TODAY, productIds: [soap.id] }, meta);
  await updateCount(maker, c.id, { items: [{ productId: soap.id, countedQty: "7" }] }, meta);
  const sub = await submitCount(maker, c.id, {}, meta);
  await decideAdjustment(admin, sub.adjustmentId!, "APPROVED", null, meta);
  ids.count = c.id;
  ids.countNoVar = (await createCount(maker, { date: TODAY, productIds: [rice.id] }, meta)).id;
  await submitCount(maker, ids.countNoVar, {}, meta);
  ids.draftCount = (await createCount(maker, { date: TODAY, productIds: [rice.id] }, meta)).id;

  ids.posted2 = await buy(s1, rice.id, TODAY); // no payments or returns: reversible through the application
  ids.draft = (await createPurchase(admin, { date: TODAY, supplierId: s1, items: [{ productId: soap.id, qty: "1", rate: "10" }], costs: [] }, meta)).id;
}, 120000);

describe("posted purchases", () => {
  it("refuse direct UPDATE of financial and stock fields, DELETE, and any status change but a real reversal", async () => {
    for (const set of [`"grandTotal" = 1`, `"subtotal" = 1`, `"discount" = 5`, `"date" = '2026-11-01'`, `"supplierId" = '${s2}'`, `"journalEntryId" = NULL`,
      `"purchaseNo" = 'X-1'`, `"warehouseId" = 'x'`, `"costAllocation" = NULL`, `"postedById" = NULL`, `"status" = 'DRAFT'`, `"status" = 'CANCELLED'`]) {
      await refused(`UPDATE "purchases" SET ${set} WHERE "id" = $1`, IMM, ids.posted);
    }
    await refused(`DELETE FROM "purchases" WHERE "id" = $1`, /DMS_IMMUTABLE: a posted purchase cannot be deleted/, ids.posted);
    // marking it reversed while its journal entry is live would leave stock and books unreversed
    await refused(`UPDATE "purchases" SET "status" = 'REVERSED' WHERE "id" = $1`, /only after its journal entry is reversed/, ids.posted2);
    await refused(`INSERT INTO "purchases" ("id","purchaseNo","date","supplierId","warehouseId","subtotal","grandTotal","status","createdById","updatedAt")
      SELECT 'fake', 'PUR-FAKE', now(), "supplierId", "warehouseId", 1, 1, 'POSTED', "createdById", now() FROM "purchases" WHERE "id" = $1`, IMM, ids.posted);
    const p = await one<{ grandTotal: string; status: string }>(`SELECT "grandTotal"::text, "status"::text FROM "purchases" WHERE "id" = $1`, ids.posted);
    expect(p).toEqual({ grandTotal: "600.00", status: "POSTED" });
  });

  it("refuse changes to the lines and costs of a posted purchase", async () => {
    await refused(`UPDATE "purchase_items" SET "qty" = 99 WHERE "purchaseId" = $1`, /lines of a posted purchases cannot be changed/, ids.posted);
    await refused(`UPDATE "purchase_items" SET "landedUnitCost" = 1 WHERE "purchaseId" = $1`, IMM, ids.posted);
    await refused(`DELETE FROM "purchase_items" WHERE "purchaseId" = $1`, IMM, ids.posted);
    await refused(`INSERT INTO "purchase_items" ("id","purchaseId","productId","qty","rate","lineTotal","landedUnitCost") VALUES ('x', $1, $2, 1, 1, 1, 1)`, IMM, ids.posted, rice.id);
    await refused(`UPDATE "purchase_items" SET "purchaseId" = $1 WHERE "purchaseId" = $2`, IMM, ids.draft, ids.posted); // move a line out
    await refused(`UPDATE "purchase_costs" SET "amount" = 1 WHERE "purchaseId" = $1`, IMM, ids.posted);
    await refused(`DELETE FROM "purchase_costs" WHERE "purchaseId" = $1`, IMM, ids.posted);
  });

  it("allow the derived payment status to follow payments, as the application does", async () => {
    expect(await sql(`UPDATE "purchases" SET "paymentStatus" = 'PARTIAL', "updatedAt" = now() WHERE "id" = $1`, ids.posted)).toBe(1);
  });
});

describe("purchase returns", () => {
  it("refuse direct UPDATE, DELETE and status changes of a posted return and its lines", async () => {
    for (const set of [`"total" = 0`, `"date" = '2026-11-01'`, `"refundAccountId" = '${cashId}'`, `"journalEntryId" = NULL`, `"status" = 'DRAFT'`, `"status" = 'REVERSED'`, `"reason" = 'x'`]) {
      await refused(`UPDATE "purchase_returns" SET ${set} WHERE "id" = $1`, /a posted purchase return cannot be changed/, ids.ret);
    }
    await refused(`DELETE FROM "purchase_returns" WHERE "id" = $1`, /a posted purchase return cannot be deleted/, ids.ret);
    await refused(`UPDATE "purchase_return_items" SET "qty" = 9 WHERE "returnId" = $1`, IMM, ids.ret);
    await refused(`UPDATE "purchase_return_items" SET "lineTotal" = 0 WHERE "returnId" = $1`, IMM, ids.ret);
    await refused(`DELETE FROM "purchase_return_items" WHERE "returnId" = $1`, IMM, ids.ret);
    await refused(`INSERT INTO "purchase_returns" ("id","returnNo","date","supplierId","warehouseId","total","status","createdById")
      SELECT 'fake', 'PR-FAKE', now(), "supplierId", "warehouseId", 1, 'POSTED', "createdById" FROM "purchase_returns" WHERE "id" = $1`, IMM, ids.ret);
  });
});

describe("supplier payments and allocations", () => {
  it("refuse direct UPDATE and DELETE; a payment is only reversed after its journal entry", async () => {
    for (const set of [`"amount" = 1`, `"supplierId" = '${s2}'`, `"moneyAccountId" = 'x'`, `"date" = '2026-11-01'`, `"journalEntryId" = 'x'`]) {
      await refused(`UPDATE "purchase_payments" SET ${set} WHERE "id" = $1`, /can only be reversed/, ids.payment);
    }
    await refused(`UPDATE "purchase_payments" SET "status" = 'REVERSED' WHERE "id" = $1`, /only after its journal entry is reversed/, ids.payment);
    await refused(`DELETE FROM "purchase_payments" WHERE "id" = $1`, /cannot be deleted; reverse them instead/, ids.payment);
    await refused(`INSERT INTO "purchase_payments" ("id","paymentNo","date","supplierId","moneyAccountId","amount","status","journalEntryId","createdById")
      SELECT 'fake', 'PAY-FAKE', now(), "supplierId", "moneyAccountId", 1, 'REVERSED', 'none', "createdById" FROM "purchase_payments" WHERE "id" = $1`, IMM, ids.payment);
  });

  it("keep allocations as history and allocate only to a posted purchase of the same supplier", async () => {
    await refused(`UPDATE "purchase_payment_allocations" SET "amount" = 1 WHERE "paymentId" = $1`, /cannot be updated or deleted/, ids.payment);
    await refused(`DELETE FROM "purchase_payment_allocations" WHERE "paymentId" = $1`, IMM, ids.payment);
    await refused(`INSERT INTO "purchase_payment_allocations" ("paymentId","purchaseId","amount") VALUES ($1, $2, 1)`, /same supplier/, ids.payment, ids.s2Purchase);
    await refused(`INSERT INTO "purchase_payment_allocations" ("paymentId","purchaseId","amount") VALUES ($1, $2, 1)`, /posted purchase/, ids.payment, ids.draft);
    const total = await one<{ s: string }>(`SELECT SUM("amount")::text s FROM "purchase_payment_allocations" WHERE "paymentId" = $1`, ids.payment);
    expect(total.s).toBe("100.00");
  });
});

describe("stock adjustments", () => {
  it("refuse direct UPDATE and DELETE of a posted adjustment and its lines", async () => {
    for (const set of [`"date" = '2026-11-01'`, `"reason" = 'DAMAGE'`, `"approvedById" = NULL`, `"journalEntryId" = NULL`, `"status" = 'DRAFT'`, `"status" = 'REVERSED'`, `"note" = 'x'`]) {
      await refused(`UPDATE "stock_adjustments" SET ${set} WHERE "id" = $1`, /a posted stock adjustment cannot be changed/, ids.adj);
    }
    await refused(`DELETE FROM "stock_adjustments" WHERE "id" = $1`, /a posted stock adjustment cannot be deleted/, ids.adj);
    await refused(`UPDATE "stock_adjustment_items" SET "qty" = -5 WHERE "adjustmentId" = $1`, IMM, ids.adj);
    await refused(`UPDATE "stock_adjustment_items" SET "unitCost" = 0 WHERE "adjustmentId" = $1`, IMM, ids.adj);
    await refused(`DELETE FROM "stock_adjustment_items" WHERE "adjustmentId" = $1`, IMM, ids.adj);
    await refused(`INSERT INTO "stock_adjustments" ("id","adjustmentNo","date","warehouseId","reason","status","createdById")
      SELECT 'fake', 'ADJ-FAKE', now(), "warehouseId", 'CORRECTION', 'POSTED', "createdById" FROM "stock_adjustments" WHERE "id" = $1`, IMM, ids.adj);
  });

  it("refuse posting a draft by SQL without an approved request decided by another user (maker-checker)", async () => {
    const adminId = admin.user.id;
    await refused(`UPDATE "stock_adjustments" SET "status" = 'POSTED', "approvedById" = $2, "approvedAt" = now() WHERE "id" = $1`, /DMS_APPROVAL_REQUIRED/, ids.draftAdj, adminId);
    await refused(`UPDATE "stock_adjustments" SET "status" = 'POSTED', "approvedById" = "createdById", "approvedAt" = now() WHERE "id" = $1`, /adj_not_self_approved/, ids.draftAdj);
    // a forged approval that the maker decided on their own request does not count either
    await expect(prisma.$transaction([
      prisma.$executeRawUnsafe(`INSERT INTO "approval_requests" ("id","type","entity","entityId","reason","status","requestedById","decidedById","decidedAt")
        VALUES ('forged', 'STOCK_ADJUSTMENT', 'StockAdjustment', $1, 'x', 'APPROVED', $2, $2, now())`, ids.draftAdj, adminId),
      prisma.$executeRawUnsafe(`UPDATE "stock_adjustments" SET "status" = 'POSTED', "approvedById" = $2, "approvedAt" = now() WHERE "id" = $1`, ids.draftAdj, adminId),
    ])).rejects.toThrow(/approval_not_self|DMS_APPROVAL_REQUIRED|DMS_APPROVAL_INTEGRITY/);
    // Also inside the application's own (attested) transaction: the forged row is refused, and a
    // self-decided one cannot be made either (migration 20261219001100).
    await expect(withTx(async (tx) => {
      await tx.$executeRawUnsafe(`INSERT INTO "approval_requests" ("id","type","entity","entityId","reason","status","requestedById","decidedById","decidedAt")
        VALUES ('forged2', 'STOCK_ADJUSTMENT', 'StockAdjustment', $1, 'x', 'APPROVED', $2, $2, now())`, ids.draftAdj, adminId);
    })).rejects.toThrow(/must be PENDING and undecided/);
    await expect(withTx(async (tx) => {
      const r = await tx.approvalRequest.create({ data: { type: "STOCK_ADJUSTMENT", entity: "StockAdjustment", entityId: ids.draftAdj, reason: "x", requestedById: adminId } });
      await tx.approvalRequest.update({ where: { id: r.id }, data: { status: "APPROVED", decidedById: adminId, decidedAt: new Date() } });
    })).rejects.toThrow(/approval_not_self/);
    expect((await prisma.stockAdjustment.findUniqueOrThrow({ where: { id: ids.draftAdj } })).status).toBe("DRAFT");
  });
});

describe("stock counts", () => {
  it("refuse direct UPDATE and DELETE of a posted count and its lines", async () => {
    for (const id of [ids.count, ids.countNoVar]) {
      for (const set of [`"date" = '2026-11-01'`, `"adjustmentId" = 'other'`, `"status" = 'DRAFT'`, `"approvedById" = 'other'`, `"countNo" = 'X-1'`, `"note" = 'changed'`]) {
        await refused(`UPDATE "stock_counts" SET ${set} WHERE "id" = $1`, /a posted stock count cannot be changed/, id);
      }
      await refused(`DELETE FROM "stock_counts" WHERE "id" = $1`, /a posted stock count cannot be deleted/, id);
      await refused(`UPDATE "stock_count_items" SET "countedQty" = 0 WHERE "countId" = $1`, IMM, id);
      await refused(`UPDATE "stock_count_items" SET "systemQty" = 0 WHERE "countId" = $1`, IMM, id);
      await refused(`DELETE FROM "stock_count_items" WHERE "countId" = $1`, IMM, id);
    }
  });

  it("refuse posting a count with differences except through its approved adjustment", async () => {
    await sql(`UPDATE "stock_count_items" SET "countedQty" = "systemQty" + 1 WHERE "countId" = $1`, ids.draftCount); // drafts stay editable
    await refused(`UPDATE "stock_counts" SET "status" = 'POSTED' WHERE "id" = $1`, /posts only through an approved adjustment/, ids.draftCount);
    await refused(`UPDATE "stock_counts" SET "status" = 'POSTED', "adjustmentId" = $2 WHERE "id" = $1`, /DMS_APPROVAL_REQUIRED/, ids.draftCount, ids.draftAdj);
  });
});

describe("other bypass paths", () => {
  const tables = ["purchases", "purchase_items", "purchase_costs", "purchase_payments", "purchase_payment_allocations", "purchase_returns",
    "purchase_return_items", "stock_adjustments", "stock_adjustment_items", "stock_counts", "stock_count_items"];

  it.each(tables)("TRUNCATE %s is refused, also with CASCADE", async (table) => {
    // without CASCADE PostgreSQL may already refuse a table that others reference; with CASCADE the trigger refuses
    await refused(`TRUNCATE "${table}"`, new RegExp(`DMS_IMMUTABLE: ${table} cannot be truncated|referenced in a foreign key`));
    await refused(`TRUNCATE "${table}" CASCADE`, /DMS_IMMUTABLE: .* cannot be truncated/);
  });

  it("switching triggers off for a session needs a superuser (a superuser can: documented limitation)", async () => {
    // The application's role: always refused (OD-42).
    await expect(prisma.$executeRawUnsafe(`SET session_replication_role = replica`)).rejects.toThrow(/permission denied/);
    // The owner of the tables: refused unless it is a superuser.
    const [{ rolsuper }] = await ownerDb.$queryRaw<{ rolsuper: boolean }[]>`SELECT rolsuper FROM pg_roles WHERE rolname = current_user`;
    const attempt = ownerDb.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
      await tx.$executeRawUnsafe(`UPDATE "purchases" SET "grandTotal" = 1 WHERE "id" = $1`, ids.posted);
      throw new Error("ROLLBACK_PROBE"); // never keep the change
    });
    if (!rolsuper) {
      // the owner in a normal installation (README): refused
      await expect(attempt).rejects.toThrow(/permission denied/);
    } else {
      // CI's database user is a superuser: it bypasses the triggers, as docs/DATABASE.md §11 states
      await expect(attempt).rejects.toThrow(/ROLLBACK_PROBE/);
    }
    expect((await one<{ g: string }>(`SELECT "grandTotal"::text g FROM "purchases" WHERE "id" = $1`, ids.posted)).g).toBe("600.00");
  });

  it("a write through a CTE or a multi-row statement meets the same triggers", async () => {
    await refused(`WITH x AS (SELECT "id" FROM "purchases" WHERE "status" = 'POSTED') UPDATE "purchases" p SET "grandTotal" = 0 FROM x WHERE p."id" = x."id"`, IMM);
    await refused(`DELETE FROM "stock_adjustments" WHERE "status" <> 'DRAFT'`, IMM);
  });
});

describe("approved workflows keep working", () => {
  it("drafts are edited and deleted; purchases and payments are reversed; ledgers stay consistent", async () => {
    // draft purchase: edit through the application, then delete
    await updatePurchase(admin, ids.draft, { date: TODAY, supplierId: s1, items: [{ productId: soap.id, qty: "2", rate: "10" }], costs: [] }, meta);
    await deletePurchase(admin, ids.draft, meta);
    expect(await prisma.purchase.count({ where: { id: ids.draft } })).toBe(0);
    // draft adjustment: edit and delete through the application
    await updateAdjustment(maker, ids.draftAdj, { date: "2026-12-04", reason: "DAMAGE", items: [{ productId: soap.id, qty: "-2" }] }, meta);
    await deleteAdjustment(maker, ids.draftAdj, meta);
    // reversals through the application
    await reverseSupplierPayment(admin, ids.payment, { date: TODAY, reason: "Wrong supplier" }, meta);
    await reversePurchase(admin, ids.posted2, { date: TODAY, reason: "Entered twice" }, meta);
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: ids.posted2 } })).status).toBe("REVERSED");
    expect((await prisma.purchasePayment.findUniqueOrThrow({ where: { id: ids.payment } })).status).toBe("REVERSED");
    // a reversed payment and purchase are final
    await refused(`UPDATE "purchase_payments" SET "status" = 'POSTED' WHERE "id" = $1`, IMM, ids.payment);
    await refused(`UPDATE "purchases" SET "status" = 'POSTED' WHERE "id" = $1`, IMM, ids.posted2);
    const failed = (await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok);
    expect(failed).toEqual([]);
  });
});
