/**
 * Commission to pay in the E2E database (docs/PHASE5_STEP10A_PLAN.md §6): a statement covers only a month that has ended,
 * and the browser specs trade today. Through the application's own services: last month an SR sells and collects
 * ৳10,00,000 at 10 %; the statement is submitted by one user and approved by another, so ৳1,00,000 is owed.
 * Started by phase5zzzzz-commission-payments.spec.ts with `tsx --conditions=react-server`, like run-worker.ts.
 */
import { prisma } from "@/server/db";
import { createSession, validateSession, type AuthContext } from "@/server/auth/session";
import { createRep } from "@/server/modules/sr/service";
import { setCustomerRep } from "@/server/modules/sr/assignments";
import { createCustomer } from "@/server/modules/customers/service";
import { createPurchase, postPurchase } from "@/server/modules/purchases/service";
import { createSale, postSale } from "@/server/modules/sales/service";
import { createCollection } from "@/server/modules/sales/collections";
import { calculateStatement, createRule, submitStatement } from "@/server/modules/sr/commission";
import { decide } from "@/server/modules/approvals/decide";
import { todayISO } from "@/lib/dates";

const meta = { ip: "127.0.0.1", requestId: "e2e-commission" };
async function as(username: string) {
  const u = await prisma.user.findUniqueOrThrow({ where: { username } });
  return (await validateSession(prisma, (await createSession(prisma, u.id, { ip: "127.0.0.1" })).token)) as AuthContext;
}

async function main() {
  if (!/e2e/i.test(new URL(process.env.DATABASE_URL ?? "").pathname)) throw new Error("Refusing a database whose name does not contain 'e2e'");
  const [y, m] = todayISO().split("-").map(Number);
  const month = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  const [admin, salma] = [await as("superadmin"), await as("salma")];
  const rep = await createRep(admin, { name: "Commission Rep", type: "SR", mobile: "01911000777" }, meta);
  const customer = await createCustomer(admin, { name: "Commission Store", mobile: "01811000777", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "2000000" }, meta);
  await setCustomerRep(admin, customer.id, { repId: rep.id, reason: "Commission example" }, meta);
  const like = await prisma.product.findFirstOrThrow({ select: { categoryId: true, unitId: true } });
  const product = await prisma.product.create({ data: { code: "E2E-COMMISSION", name: "Commission Example Item", ...like, purchasePrice: "8000", wholesalePrice: "10000", retailPrice: "10000", minStock: "0" } });
  const supplier = await prisma.supplier.findFirstOrThrow({ select: { id: true } });
  const p = await createPurchase(admin, { date: `${month}-02`, supplierId: supplier.id, items: [{ productId: product.id, qty: "100", rate: "8000" }], costs: [] }, meta);
  await postPurchase(admin, p.id, {}, meta);
  const s = await createSale(admin, { date: `${month}-03`, customerId: customer.id, channel: "WHOLESALE", items: [{ productId: product.id, qty: "100" }] }, meta);
  await postSale(admin, s.id, {}, meta);
  const cash = await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH", isActive: true }, select: { id: true } });
  await createCollection(admin, { date: `${month}-04`, customerId: customer.id, moneyAccountId: cash.id, amount: "1000000" }, meta);
  await createRule(admin, { repId: rep.id, rate: "10", effectiveFrom: `${month}-01` }, meta);
  const st = await calculateStatement(salma, { repId: rep.id, month }, meta);
  const r = await submitStatement(salma, st.id, meta);
  await decide(admin, r.approvalId, "APPROVED", null, meta);
  console.log("RESULT ok");
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
