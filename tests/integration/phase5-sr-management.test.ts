/**
 * Phase 5 Step 2 (docs/PHASE5_PLAN.md M1): managed areas, rep profile and hierarchy, customer assignment with
 * history, the invoice rep stamped at posting (B6) and SR self-service scoping (P5-Q5) — in the services, the
 * API and the database.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { ownerDb } from "../owner-db";
import { createArea, setAreaStatus, updateArea } from "@/server/modules/sr/areas";
import { createRep, setRepUser, updateRep } from "@/server/modules/sr/service";
import { activeRepId, assignmentHistory, setCustomerRep } from "@/server/modules/sr/assignments";
import { createCustomer, updateCustomer } from "@/server/modules/customers/service";
import { createSale, postSale } from "@/server/modules/sales/service";
import { createOrder } from "@/server/modules/sales/orders";
import { postJournal } from "@/server/posting/journal";
import { commitImport, uploadImport } from "@/server/modules/imports/service";
import { fundAccount, freshDb, makeSellable, meta, receiveStock, superAdmin, TODAY, userWithCustomRole, userWithRole } from "../helpers";
import { call } from "../http";
import type { AuthContext } from "@/server/auth/session";
import { GET as customersGet } from "@/app/api/v1/customers/route";
import { GET as customerGet } from "@/app/api/v1/customers/[id]/route";
import { GET as ledgerGet } from "@/app/api/v1/customers/[id]/ledger/route";
import { GET as pricesGet } from "@/app/api/v1/customers/[id]/prices/route";
import { GET as customerOptionsGet } from "@/app/api/v1/customers/options/route";
import { GET as customersExport } from "@/app/api/v1/customers/export/route";
import { GET as assignmentGet, PUT as assignmentPut } from "@/app/api/v1/customers/[id]/assignment/route";
import { GET as ordersGet, POST as ordersPost } from "@/app/api/v1/orders/route";
import { GET as orderGet, PATCH as orderPatch } from "@/app/api/v1/orders/[id]/route";
import { GET as salesGet, POST as salesPost } from "@/app/api/v1/sales/route";
import { GET as saleGet } from "@/app/api/v1/sales/[id]/route";
import { GET as salesExport } from "@/app/api/v1/sales/export/route";
import { GET as collectionsGet } from "@/app/api/v1/collections/route";
import { GET as collectionGet } from "@/app/api/v1/collections/[id]/route";
import { GET as srGet } from "@/app/api/v1/sr/route";
import { GET as repGet } from "@/app/api/v1/sr/[id]/route";
import { GET as repCustomersGet } from "@/app/api/v1/sr/[id]/customers/route";
import { GET as srOptionsGet } from "@/app/api/v1/sr/options/route";
import { POST as areasPost } from "@/app/api/v1/areas/route";
import { GET as dashboardGet } from "@/app/api/v1/dashboard/route";
import { GET as productsGet } from "@/app/api/v1/sales/products/route";
import { GET as registersExport } from "@/app/api/v1/sales/registers/export/route";
import { GET as duesExport } from "@/app/api/v1/customers/dues/export/route";
import { GET as meGet } from "@/app/api/v1/auth/me/route";
import { GET as accountsGet } from "@/app/api/v1/accounts/route";

let admin: AuthContext;
let soap: { id: string };
let cashId: string;

const fail = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as Error).message; } throw new Error("expected a refusal"); };
const rep = (name: string, type: "SR" | "DSR", mobile: string, extra: Record<string, unknown> = {}) => createRep(admin, { name, type, mobile, ...extra }, meta);
const cust = (name: string, mobile: string, extra: Record<string, unknown> = {}) =>
  createCustomer(admin, { name, mobile, type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "100000", ...extra }, meta);
const repEdit = async (id: string, patch: Record<string, unknown>) => {
  const r = await prisma.salesRepresentative.findUniqueOrThrow({ where: { id }, include: { employee: true } });
  return updateRep(admin, id, { name: r.employee.name, type: r.type, mobile: r.employee.mobile, status: r.status, ...patch }, meta);
};
const invoice = async (customerId: string, extra: Record<string, unknown> = {}) =>
  createSale(admin, { date: TODAY, customerId, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "1" }], ...extra }, meta);

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cashId, "10000");
  soap = await makeSellable({ name: "Soap", wholesale: "90", retail: "100" });
  await receiveStock(soap.id, "100", "80");
});

describe("areas (P5-Q3, B1)", () => {
  it("are unique ignoring case and spacing, renamed, deactivated and never deleted", async () => {
    const a = await createArea(admin, { name: "  Dhaka   North ", description: "Mirpur, Pallabi" }, meta);
    expect(a).toMatchObject({ name: "Dhaka North", nameKey: "dhaka north", status: "ACTIVE" });
    expect(await fail(createArea(admin, { name: "dhaka north" }, meta))).toMatch(/already exists/);
    const b = await createArea(admin, { name: "Gazipur" }, meta);
    expect(await fail(updateArea(admin, b.id, { name: "DHAKA  NORTH" }, meta))).toMatch(/already exists/);
    expect((await updateArea(admin, b.id, { name: "Gazipur Sadar" }, meta)).nameKey).toBe("gazipur sadar");
    // The database keeps the same rules on direct SQL.
    await expect(prisma.$executeRaw`INSERT INTO "areas" ("id","name","nameKey","updatedAt") VALUES ('x1','Dhaka north','dhaka north',now())`).rejects.toThrow();
    await expect(prisma.$executeRaw`INSERT INTO "areas" ("id","name","nameKey","updatedAt") VALUES ('x2','Khulna','KHULNA',now())`).rejects.toThrow(/areas_name_key_normalised/);
    await expect(ownerDb.$executeRaw`DELETE FROM "areas" WHERE "id" = ${a.id}`).rejects.toThrow(/never deleted/);
    await setAreaStatus(admin, a.id, "INACTIVE", meta);
    expect((await prisma.area.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("INACTIVE");
  });

  it("an inactive area cannot be given to a new rep or customer; those holding it keep it", async () => {
    const a = await createArea(admin, { name: "Uttara" }, meta);
    const r = await rep("Kamal", "SR", "01911000001", { areaId: a.id });
    const c = await cust("Rahim Store", "01811000001", { areaId: a.id });
    expect(c.area).toBe("Uttara"); // the label follows the managed area, so Phase 3 area filters keep working
    await setAreaStatus(admin, a.id, "INACTIVE", meta);
    expect(await fail(rep("Jamal", "SR", "01911000002", { areaId: a.id }))).toMatch(/inactive/);
    expect(await fail(cust("Karim Store", "01811000002", { areaId: a.id }))).toMatch(/inactive/);
    await repEdit(r.id, { name: "Kamal Hossain" }); // keeps its (now inactive) area
    await updateCustomer(admin, c.id, { name: "Rahim Store", mobile: "01811000001", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "0", areaId: a.id }, meta);
    const other = await cust("Other", "01811000003");
    await expect(prisma.customer.update({ where: { id: other.id }, data: { areaId: a.id } })).rejects.toThrow(/area is inactive/);
  });

  it("only sr:EDIT changes areas (API)", async () => {
    const sr = await userWithRole("SALES_REPRESENTATIVE");
    const sm = await userWithRole("SALES_MANAGER");
    expect((await call(areasPost, "/api/v1/areas", sr, { method: "POST", body: { name: "Banani" } })).status).toBe(403);
    expect((await call(areasPost, "/api/v1/areas", sm, { method: "POST", body: { name: "Banani" } })).status).toBe(200);
  });
});

describe("rep hierarchy and deactivation (P5-Q2, M1)", () => {
  it("a DSR works under one active SR; an SR has no supervisor; an SR with DSRs cannot become a DSR", async () => {
    const sr = await rep("Kamal", "SR", "01911000001");
    const sr2 = await rep("Nasir", "SR", "01911000002");
    const dsr = await rep("Babul", "DSR", "01911000003", { supervisorId: sr.id });
    expect((await prisma.salesRepresentative.findUniqueOrThrow({ where: { id: dsr.id } })).supervisorId).toBe(sr.id);
    expect(await fail(rep("Shafiq", "SR", "01911000004", { supervisorId: sr.id }))).toMatch(/SR has no supervisor/);
    expect(await fail(rep("Rubel", "DSR", "01911000005", { supervisorId: dsr.id }))).toMatch(/active SR/);
    expect(await fail(repEdit(sr.id, { type: "DSR", supervisorId: sr2.id }))).toMatch(/supervises DSRs/);
    // Database: SR with a supervisor, DSR under a DSR, self-supervision, SR with DSRs turned DSR.
    await expect(prisma.salesRepresentative.update({ where: { id: sr2.id }, data: { supervisorId: sr.id } })).rejects.toThrow(/SR has no supervisor/);
    const d2 = await rep("Rubel", "DSR", "01911000006");
    await expect(prisma.salesRepresentative.update({ where: { id: d2.id }, data: { supervisorId: dsr.id } })).rejects.toThrow(/must be an active SR/);
    await expect(prisma.salesRepresentative.update({ where: { id: d2.id }, data: { supervisorId: d2.id } })).rejects.toThrow(/must be an active SR/);
    await expect(prisma.salesRepresentative.update({ where: { id: sr.id }, data: { type: "DSR" } })).rejects.toThrow(/cannot become a DSR/);
    await expect(ownerDb.$executeRaw`DELETE FROM "sales_representatives" WHERE "id" = ${d2.id}`).rejects.toThrow(/never deleted/);
  });

  it("deactivation is refused with assigned customers, active DSRs or an SR Receivable balance", async () => {
    const sr = await rep("Kamal", "SR", "01911000001");
    const dsr = await rep("Babul", "DSR", "01911000003", { supervisorId: sr.id });
    const c = await cust("Rahim Store", "01811000001");
    await setCustomerRep(admin, c.id, { repId: dsr.id, reason: "Route 7" }, meta);
    expect(await fail(repEdit(dsr.id, { status: "INACTIVE" }))).toMatch(/assigned customer/);
    await expect(prisma.salesRepresentative.update({ where: { id: dsr.id }, data: { status: "INACTIVE" } })).rejects.toThrow(/assigned customers/);
    expect(await fail(repEdit(sr.id, { status: "INACTIVE" }))).toMatch(/active DSR/);
    await expect(prisma.salesRepresentative.update({ where: { id: sr.id }, data: { status: "INACTIVE" } })).rejects.toThrow(/supervises active DSRs/);

    await setCustomerRep(admin, c.id, { repId: null, reason: "Customer moved" }, meta);
    await repEdit(dsr.id, { status: "INACTIVE", exitDate: TODAY }); // P2: an exit date (Phase 5 Step 6b)
    // An open SR Receivable balance (from journal lines) blocks it too.
    await withTx((tx) => postJournal(tx, { date: TODAY, source: "SR_COLLECTION", narration: "field cash", userId: admin.user.id,
      lines: [{ account: { key: "SR_RECEIVABLE" }, debit: "500.00", salesRepId: sr.id }, { account: { key: "AR" }, credit: "500.00", customerId: c.id }] }));
    expect(await fail(repEdit(sr.id, { status: "INACTIVE" }))).toMatch(/SR Receivable balance of ৳500/);
    await expect(prisma.salesRepresentative.update({ where: { id: sr.id }, data: { status: "INACTIVE" } })).rejects.toThrow(/open SR Receivable/);
  });
});

describe("customer assignment (P5-Q4, B5)", () => {
  it("one active rep, history kept with who and why; reason required; Walk-in and inactive reps refused", async () => {
    const a = await rep("Kamal", "SR", "01911000001");
    const b = await rep("Babul", "DSR", "01911000002");
    const c = await cust("Rahim Store", "01811000001");
    expect(await fail(setCustomerRep(admin, c.id, { repId: a.id, reason: "  " }, meta))).toMatch(/Reason is required/);
    await setCustomerRep(admin, c.id, { repId: a.id, reason: "New route" }, meta);
    expect(await fail(setCustomerRep(admin, c.id, { repId: a.id, reason: "again" }, meta))).toMatch(/already assigned/);
    await setCustomerRep(admin, c.id, { repId: b.id, reason: "Kamal moved to Gazipur" }, meta);
    expect(await activeRepId(prisma, c.id)).toBe(b.id);
    const h = await assignmentHistory(c.id);
    expect(h.map((x) => [x.rep.id, x.startReason, x.endReason, !!x.endedAt])).toEqual([[b.id, "Kamal moved to Gazipur", null, false], [a.id, "New route", "Kamal moved to Gazipur", true]]);
    const walkIn = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
    expect(await fail(setCustomerRep(admin, walkIn.id, { repId: a.id, reason: "x" }, meta))).toMatch(/Walk-in/);
    const off = await rep("Off", "SR", "01911000009", { status: "INACTIVE", exitDate: TODAY }); // P2
    expect(await fail(setCustomerRep(admin, c.id, { repId: off.id, reason: "x" }, meta))).toMatch(/active SR\/DSR/);
  });

  it("the database keeps one open assignment, history immutable and never deleted", async () => {
    const a = await rep("Kamal", "SR", "01911000001");
    const b = await rep("Nasir", "SR", "01911000002");
    const c = await cust("Rahim Store", "01811000001");
    await setCustomerRep(admin, c.id, { repId: a.id, reason: "start" }, meta);
    const row = await prisma.customerRepAssignment.findFirstOrThrow({ where: { customerId: c.id } });
    await expect(prisma.customerRepAssignment.create({ data: { customerId: c.id, repId: b.id, startedById: admin.user.id, startReason: "second" } })).rejects.toThrow();
    await expect(prisma.customerRepAssignment.update({ where: { id: row.id }, data: { repId: b.id } })).rejects.toThrow(/only the end/);
    await expect(prisma.customerRepAssignment.update({ where: { id: row.id }, data: { endedAt: new Date(), endedById: admin.user.id } })).rejects.toThrow(/cra_reasons/);
    await expect(ownerDb.$executeRaw`DELETE FROM "customer_rep_assignments" WHERE "id" = ${row.id}`).rejects.toThrow(/never deleted/);
    const walkIn = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
    await expect(prisma.customerRepAssignment.create({ data: { customerId: walkIn.id, repId: b.id, startedById: admin.user.id, startReason: "x" } })).rejects.toThrow(/Walk-in/);
    await setCustomerRep(admin, c.id, { repId: b.id, reason: "change" }, meta);
    await expect(prisma.customerRepAssignment.update({ where: { id: row.id }, data: { endReason: "rewritten" } })).rejects.toThrow(/ended customer assignment/);
  });

  it("needs sr:EDIT (API)", async () => {
    const a = await rep("Kamal", "SR", "01911000001");
    const c = await cust("Rahim Store", "01811000001");
    const body = { repId: a.id, reason: "start" };
    for (const role of ["SALES_REPRESENTATIVE", "DATA_ENTRY_OPERATOR", "ACCOUNTANT"]) {
      const u = await userWithRole(role);
      expect((await call(assignmentPut, `/api/v1/customers/${c.id}/assignment`, u, { method: "PUT", params: { id: c.id }, body })).status, role).toBe(403);
    }
    const sm = await userWithRole("SALES_MANAGER");
    expect((await call(assignmentPut, `/api/v1/customers/${c.id}/assignment`, sm, { method: "PUT", params: { id: c.id }, body })).status).toBe(200);
  });
});

describe("rep on invoices and orders (B6, P5-Q4)", () => {
  it("an invoice takes the customer's rep at posting and keeps it after a reassignment; no manual rep", async () => {
    const a = await rep("Kamal", "SR", "01911000001");
    const b = await rep("Nasir", "SR", "01911000002");
    const c = await cust("Rahim Store", "01811000001");
    const none = await invoice(c.id);
    await postSale(admin, none.id, {}, meta);
    expect((await prisma.sale.findUniqueOrThrow({ where: { id: none.id } })).salesRepId).toBeNull(); // no rep, no commission later

    await setCustomerRep(admin, c.id, { repId: a.id, reason: "start" }, meta);
    const d = await invoice(c.id);
    expect((await prisma.sale.findUniqueOrThrow({ where: { id: d.id } })).salesRepId).toBe(a.id); // draft shows it
    await setCustomerRep(admin, c.id, { repId: b.id, reason: "change" }, meta);
    await postSale(admin, d.id, {}, meta);
    expect((await prisma.sale.findUniqueOrThrow({ where: { id: d.id } })).salesRepId).toBe(b.id); // stamped at posting
    await setCustomerRep(admin, c.id, { repId: a.id, reason: "back" }, meta);
    expect((await prisma.sale.findUniqueOrThrow({ where: { id: d.id } })).salesRepId).toBe(b.id); // never changes after
    await expect(prisma.sale.update({ where: { id: d.id }, data: { salesRepId: a.id } })).rejects.toThrow(/cannot be modified/);

    expect(await fail(invoice(c.id, { salesRepId: b.id }))).toMatch(/cannot be chosen/);
    const sm = await userWithRole("SALES_MANAGER");
    const r = await call(salesPost, "/api/v1/sales", sm, { method: "POST", idempotencyKey: "b6-manual-1", body: { date: TODAY, customerId: c.id, channel: "WHOLESALE", salesRepId: b.id, items: [{ productId: soap.id, qty: "1" }] } });
    expect([r.status, r.json.error?.message]).toEqual([422, expect.stringMatching(/cannot be chosen/)]);
    expect(await fail(createOrder(admin, { date: TODAY, customerId: c.id, channel: "WHOLESALE", salesRepId: b.id, items: [{ productId: soap.id, qty: "1" }] }, meta))).toMatch(/cannot be chosen/);
    const o = await createOrder(admin, { date: TODAY, customerId: c.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "1" }] }, meta);
    expect((await prisma.salesOrder.findUniqueOrThrow({ where: { id: o.id } })).salesRepId).toBe(a.id); // for information
  });

  it("the database refuses posting an invoice whose rep is not the customer's active rep", async () => {
    const a = await rep("Kamal", "SR", "01911000001");
    const b = await rep("Nasir", "SR", "01911000002");
    const c = await cust("Rahim Store", "01811000001");
    await setCustomerRep(admin, c.id, { repId: a.id, reason: "start" }, meta);
    const d = await invoice(c.id);
    const post = (repId: string | null) => prisma.sale.update({ where: { id: d.id }, data: { status: "POSTED", postedById: admin.user.id, postedAt: new Date(), invoiceNo: "INV-X", salesRepId: repId } });
    await expect(post(b.id)).rejects.toThrow(/customer's assigned SR\/DSR at posting/);
    await expect(post(null)).rejects.toThrow(/customer's assigned SR\/DSR at posting/);
  });
});

describe("SR self-service scoping (P5-Q5): no access to another rep's data by id, filter or export", () => {
  let me: Awaited<ReturnType<typeof userWithRole>>;
  let mine: { id: string }, theirs: { id: string };
  let myRep: { id: string }, otherRep: { id: string };
  let theirSale: { id: string }, mySale: { id: string };
  let theirOrder: { id: string };
  let theirPayment: { id: string };

  beforeEach(async () => {
    myRep = await rep("Kamal", "SR", "01911000001");
    otherRep = await rep("Nasir", "SR", "01911000002");
    mine = await cust("Rahim Store", "01811000001");
    theirs = await cust("Karim Traders", "01811000002");
    await setCustomerRep(admin, mine.id, { repId: myRep.id, reason: "start" }, meta);
    await setCustomerRep(admin, theirs.id, { repId: otherRep.id, reason: "start" }, meta);
    mySale = await invoice(mine.id);
    await postSale(admin, mySale.id, {}, meta);
    theirSale = await invoice(theirs.id);
    await postSale(admin, theirSale.id, { paidAmount: "90", moneyAccountId: cashId }, meta);
    theirPayment = await prisma.salesPayment.findFirstOrThrow({ where: { customerId: theirs.id } });
    theirOrder = await createOrder(admin, { date: TODAY, customerId: theirs.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "1" }] }, meta);
    me = await userWithRole("SALES_REPRESENTATIVE");
    await setRepUser(admin, myRep.id, { userId: me.user.id }, meta);
  });

  const ids = (r: { json: { data?: unknown } }) => ((r.json.data as { rows: { id: string }[] }).rows).map((x) => x.id);

  it("customers: list, filters, detail, ledger, prices, assignment and options", async () => {
    expect(ids(await call(customersGet, "/api/v1/customers", me))).toEqual([mine.id]);
    expect(ids(await call(customersGet, `/api/v1/customers?repId=${otherRep.id}`, me))).toEqual([]);
    expect(ids(await call(customersGet, "/api/v1/customers?search=Karim", me))).toEqual([]);
    for (const [route, path] of [[customerGet, ""], [ledgerGet, "/ledger"], [pricesGet, "/prices"], [assignmentGet, "/assignment"]] as const) {
      expect((await call(route, `/api/v1/customers/${theirs.id}${path}`, me, { params: { id: theirs.id } })).status, path).toBe(404);
      expect((await call(route, `/api/v1/customers/${mine.id}${path}`, me, { params: { id: mine.id } })).status, path).toBe(200);
    }
    const opts = (await call(customerOptionsGet, "/api/v1/customers/options", me)).json.data as { id: string }[];
    expect(opts.map((o) => o.id)).toEqual([mine.id]); // not even the Walk-in Customer
    expect((await call(productsGet, `/api/v1/sales/products?customerId=${theirs.id}`, me)).status).toBe(404);
    expect((await call(productsGet, `/api/v1/sales/products?customerId=${mine.id}`, me)).status).toBe(200);
  });

  it("orders: own customers only, by id, list and write", async () => {
    const body = (customerId: string) => ({ date: TODAY, customerId, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "2" }] });
    expect((await call(ordersPost, "/api/v1/orders", me, { method: "POST", body: body(theirs.id), idempotencyKey: "ss-order-1" })).status).toBe(404);
    const ok = await call(ordersPost, "/api/v1/orders", me, { method: "POST", body: body(mine.id), idempotencyKey: "ss-order-2" });
    expect(ok.status).toBe(200);
    const myOrder = (ok.json.data as { id: string }).id;
    expect(ids(await call(ordersGet, "/api/v1/orders", me))).toEqual([myOrder]);
    expect(ids(await call(ordersGet, `/api/v1/orders?customerId=${theirs.id}`, me))).toEqual([]);
    expect((await call(orderGet, `/api/v1/orders/${theirOrder.id}`, me, { params: { id: theirOrder.id } })).status).toBe(404);
    expect((await call(orderPatch, `/api/v1/orders/${theirOrder.id}`, me, { method: "PATCH", params: { id: theirOrder.id }, body: body(theirs.id) })).status).toBe(404);
    // Moving own draft order to another rep's customer is refused too.
    expect((await call(orderPatch, `/api/v1/orders/${myOrder}`, me, { method: "PATCH", params: { id: myOrder }, body: body(theirs.id) })).status).toBe(404);
  });

  it("invoices, collections and the rep list are scoped", async () => {
    expect(ids(await call(salesGet, "/api/v1/sales", me))).toEqual([mySale.id]);
    expect(ids(await call(salesGet, `/api/v1/sales?customerId=${theirs.id}`, me))).toEqual([]);
    expect(ids(await call(salesGet, `/api/v1/sales?salesRepId=${otherRep.id}`, me))).toEqual([]);
    expect((await call(saleGet, `/api/v1/sales/${theirSale.id}`, me, { params: { id: theirSale.id } })).status).toBe(404);
    expect((await call(saleGet, `/api/v1/sales/${mySale.id}`, me, { params: { id: mySale.id } })).status).toBe(200);
    expect(ids(await call(collectionsGet, "/api/v1/collections", me))).toEqual([]);
    expect((await call(collectionGet, `/api/v1/collections/${theirPayment.id}`, me, { params: { id: theirPayment.id } })).status).toBe(404);
    expect(ids(await call(srGet, "/api/v1/sr", me))).toEqual([myRep.id]);
    expect((await call(repGet, `/api/v1/sr/${otherRep.id}`, me, { params: { id: otherRep.id } })).status).toBe(404);
    expect((await call(repCustomersGet, `/api/v1/sr/${otherRep.id}/customers`, me, { params: { id: otherRep.id } })).status).toBe(404);
    expect(((await call(srOptionsGet, "/api/v1/sr/options", me)).json.data as { id: string }[]).map((r) => r.id)).toEqual([myRep.id]);
  });

  it("every route that has not opted in refuses a self-service account, whatever its role allows (default deny)", async () => {
    // A linked account whose role would allow exports and accounting still gets nothing outside its scope.
    const wide = await userWithCustomRole("WIDE_LINKED", [["customers", "VIEW"], ["customers", "EXPORT"], ["sales", "VIEW"], ["sales", "EXPORT"], ["accounting", "VIEW"], ["dashboard", "VIEW"]]);
    await setRepUser(admin, myRep.id, { userId: null }, meta);
    await setRepUser(admin, myRep.id, { userId: wide.user.id }, meta);
    expect((await call(customersExport, "/api/v1/customers/export", wide)).status).toBe(403);
    expect((await call(salesExport, "/api/v1/sales/export", wide)).status).toBe(403);
    expect((await call(registersExport, "/api/v1/sales/registers/export?tab=sales", wide)).status).toBe(403);
    expect((await call(duesExport, "/api/v1/customers/dues/export", wide)).status).toBe(403);
    expect((await call(accountsGet, "/api/v1/accounts", wide)).status).toBe(403);
    expect((await call(meGet, "/api/v1/auth/me", wide)).status).toBe(200);
    const d = (await call(dashboardGet, "/api/v1/dashboard", wide)).json.data as Record<string, unknown>;
    expect(d.salesToday).toBeNull();
    expect(d.overall).toBeNull();
    expect(d.selfService).toMatchObject({ repId: myRep.id, customers: 1, dueOutstanding: "90.00" });
  });

  it("linking: never a Super Admin, never a user already linked; an unlinked Sales Representative keeps Phase 3–4 visibility", async () => {
    const sa = await prisma.user.findFirstOrThrow({ where: { role: { code: "SUPER_ADMIN" } } });
    expect(await fail(setRepUser(admin, otherRep.id, { userId: sa.id }, meta))).toMatch(/Super Admin/);
    expect(await fail(setRepUser(admin, otherRep.id, { userId: me.user.id }, meta))).toMatch(/already linked/);
    const plain = await userWithRole("SALES_REPRESENTATIVE");
    expect(ids(await call(customersGet, "/api/v1/customers", plain)).sort()).toEqual([mine.id, theirs.id, (await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } })).id].sort());
    // Unlinking ends the scope at the next request.
    await setRepUser(admin, myRep.id, { userId: null }, meta);
    expect(ids(await call(customersGet, "/api/v1/customers", me)).length).toBe(3);
  });
});

describe("customer import maps area names to managed areas", () => {
  it("matches ignoring case and spacing; other text stays free text", async () => {
    const a = await createArea(admin, { name: "Dhaka North" }, meta);
    const job = await uploadImport(admin, { type: "CUSTOMERS", fileName: "c.csv", buf: Buffer.from(["Name,Mobile,Area", "Rahim,01811000001,  dhaka   NORTH", "Karim,01811000002,Old Route 9"].join("\n")) }, meta);
    await commitImport(admin, job.id, meta);
    expect(await prisma.customer.findFirstOrThrow({ where: { name: "Rahim" } })).toMatchObject({ areaId: a.id, area: "Dhaka North" });
    expect(await prisma.customer.findFirstOrThrow({ where: { name: "Karim" } })).toMatchObject({ areaId: null, area: "Old Route 9" });
  });
});
