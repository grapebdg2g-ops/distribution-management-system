/** Postings at the same moment: no deadlock error reaches the user, numbers have no gaps, and the books balance. */
import { beforeAll, expect, it, vi } from "vitest";
import { prisma, withTx } from "@/server/db";
import { createCustomer } from "@/server/modules/customers/service";
import { createCollection } from "@/server/modules/sales/collections";
import { createSale, postSale } from "@/server/modules/sales/service";
import { createPurchase, postPurchase, recordSupplierPayment } from "@/server/modules/purchases/service";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, fundAccount, makeSellable, meta, receiveStock, superAdmin, TODAY } from "../helpers";

let admin: Awaited<ReturnType<typeof superAdmin>>["auth"];
let cash: string;
const lanes: { product: string; customer: string; supplier: string }[] = [];

beforeAll(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  cash = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cash, "1000000");
  for (let i = 0; i < 6; i += 1) {
    const product = await makeSellable({ name: `Item ${i}`, wholesale: "100", retail: "100" });
    await receiveStock(product.id, "100", "50", "2026-12-01");
    const customer = await createCustomer(admin, { name: `Shop ${i}`, mobile: `0181000000${i}`, type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "100000" }, meta);
    const supplier = await prisma.supplier.create({ data: { code: `CS${i}`, companyName: `Supplier ${i}`, mobile: `0171000000${i}` } });
    lanes.push({ product: product.id, customer: customer.id, supplier: supplier.id });
  }
}, 60_000);

it("sales with payment, collections, purchases with payment and supplier payments side by side", async () => {
  await Promise.all(lanes.map(async (l, i) => {
    for (let k = 0; k < 5; k += 1) {
      if (i % 2) {
        const s = await createSale(admin, { date: TODAY, customerId: l.customer, channel: "WHOLESALE", items: [{ productId: l.product, qty: "2" }] }, meta);
        await postSale(admin, s.id, { paidAmount: "50", moneyAccountId: cash }, meta);
        const p = await createPurchase(admin, { date: TODAY, supplierId: l.supplier, items: [{ productId: l.product, qty: "1", rate: "50" }], costs: [] }, meta);
        await postPurchase(admin, p.id, { paidAmount: "10", moneyAccountId: cash }, meta);
      } else {
        await createCollection(admin, { date: TODAY, customerId: l.customer, moneyAccountId: cash, amount: String(10 + k) }, meta);
        await recordSupplierPayment(admin, { supplierId: l.supplier, date: TODAY, moneyAccountId: cash, amount: String(10 + k) }, meta);
      }
    }
  }));
  const { n } = (await prisma.$queryRaw<{ n: number }[]>`SELECT (MAX(right("entryNo", 6)::int) - COUNT(*))::int AS n FROM "journal_entries"`)[0];
  expect(n).toBe(0);
  expect((await runChecks(process.env.DATABASE_URL!)).filter((c) => !c.ok)).toEqual([]);
}, 60_000);

it("a transaction ended by a deadlock is run again; other errors are not", async () => {
  const [a, b] = lanes.map((l) => l.customer);
  let runs = 0;
  let holding = 0;
  let both: () => void = () => {};
  const ready = new Promise<void>((r) => { both = r; });
  const lock = (first: string, second: string) => withTx(async (tx) => {
    runs += 1;
    await tx.$queryRaw`SELECT "id" FROM "customers" WHERE "id" = ${first} FOR UPDATE`;
    holding += 1;
    if (holding >= 2) both(); // go on only when each holds its first row, so the deadlock is certain
    await ready;
    await tx.$queryRaw`SELECT "id" FROM "customers" WHERE "id" = ${second} FOR UPDATE`;
    return second;
  });
  expect(await Promise.all([lock(a, b), lock(b, a)])).toEqual([b, a]);
  expect(runs).toBe(3);
  const fails = vi.fn(async () => { throw new Error("no"); });
  await expect(withTx(fails)).rejects.toThrow("no");
  expect(fails).toHaveBeenCalledTimes(1);
});
