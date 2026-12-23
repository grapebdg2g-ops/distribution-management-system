/**
 * Phase 5 Step 9b (docs/PHASE5_STEP9_PLAN.md §5, §6; OD-33, OD-34): the SR & DSR section, the own figures of an SR
 * self-service login, the Sales Progress card without targets, and the menus of the default roles.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { createRep, setRepUser } from "@/server/modules/sr/service";
import { setCustomerRep } from "@/server/modules/sr/assignments";
import { createCustomer } from "@/server/modules/customers/service";
import { createSale, postSale } from "@/server/modules/sales/service";
import { createFieldCollection, postFieldCollection } from "@/server/modules/sr/field-collections";
import { createDeposit } from "@/server/modules/sr/deposits";
import { createTarget, targetAchievementReport, updateTarget } from "@/server/modules/sr/targets";
import { postJournal } from "@/server/posting/journal";
import { getDashboard, type DashboardData } from "@/server/modules/dashboard/queries";
import { GET as dashboardGet } from "@/app/api/v1/dashboard/route";
import { NAV, DELIVERED_PHASE } from "@/lib/nav";
import { ROLE_CODES } from "@/lib/permissions";
import { can } from "@/server/auth/session";
import { call } from "../http";
import { fundAccount, freshDb, makeSellable, meta, receiveStock, superAdmin, TODAY, userWithCustomRole, userWithRole } from "../helpers";
import type { AuthContext } from "@/server/auth/session";

let admin: AuthContext;
let kamal: { id: string };
let nasir: { id: string };
const srMonth = async (a: AuthContext = admin, today = TODAY) => (await getDashboard(a, today)).srMonth!;

beforeAll(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  const cash = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cash, "10000", "2026-11-01");
  const soap = await makeSellable({ name: "Soap", wholesale: "100", retail: "110" });
  await receiveStock(soap.id, "500", "80", "2026-11-01");
  kamal = await createRep(admin, { name: "Kamal", type: "SR", mobile: "01911000001" }, meta);
  nasir = await createRep(admin, { name: "Nasir", type: "DSR", mobile: "01911000002" }, meta);
  const shop = async (name: string, mobile: string, repId: string) => {
    const c = await createCustomer(admin, { name, mobile, type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "1000000" }, meta);
    await setCustomerRep(admin, c.id, { repId, reason: "Route" }, meta);
    return c;
  };
  const rahim = await shop("Rahim Store", "01811000001", kamal.id);
  const karim = await shop("Karim Store", "01811000002", nasir.id);
  const sell = async (customerId: string, qty: string, date: string) => {
    const s = await createSale(admin, { date, customerId, channel: "WHOLESALE", items: [{ productId: soap.id, qty }] }, meta);
    await postSale(admin, s.id, {}, meta);
  };
  await sell(rahim.id, "10", "2026-11-10"); // last month to date: 1,000
  await sell(rahim.id, "8", TODAY); // Kamal: 800
  await sell(karim.id, "7", TODAY); // Nasir, no target: 700
  const poster = (await userWithRole("ACCOUNTANT")).auth;
  const enter = (customerId: string, amount: string) => createFieldCollection(admin, { date: TODAY, customerId, amount }, meta);
  await postFieldCollection(poster, (await enter(rahim.id, "300")).id, meta);
  await postFieldCollection(poster, (await enter(karim.id, "200")).id, meta);
  await enter(rahim.id, "45.50"); // waiting
  await enter(karim.id, "10");
  await createDeposit(poster, { date: TODAY, repId: kamal.id, moneyAccountId: cash, amount: "120" }, meta);
  await withTx(async (tx) => {
    for (const [repId, amount] of [[kamal.id, "90"], [nasir.id, "15"]]) {
      await postJournal(tx, {
        date: TODAY, source: "COMMISSION", narration: "test commission", userId: admin.user.id,
        lines: [{ account: { key: "COMMISSION_EXPENSE" }, debit: amount, salesRepId: repId }, { account: { key: "COMMISSION_PAYABLE" }, credit: amount, salesRepId: repId }],
      });
    }
  });
});

describe("SR & DSR — this month (OD-34)", () => {
  it("without a target: balances and waiting entries; no percentage", async () => {
    expect(await srMonth()).toEqual({
      fieldCash: "380.00", commissionPayable: "105.00", pendingCollections: { count: 2, amount: "55.50" },
      targets: { month: "2026-12", withTarget: 0, withoutTarget: 2, sales: { achieved: "0.00", target: "0.00", percent: null }, collections: { achieved: "0.00", target: "0.00", percent: null } },
    });
    const { overall } = await getDashboard(admin, TODAY);
    expect(Number(overall!.srBalance)).toBe(380); // the same balances as the accounting card
    expect(Number(overall!.commissionPayable)).toBe(105);
  });

  it("with a target: B8 figures of the Targets page, for the SR / DSRs that have one", async () => {
    const t = await createTarget(admin, { repId: kamal.id, month: "2026-12", salesTarget: "3000", collectionTarget: "0" }, meta);
    let { targets } = await srMonth();
    expect(targets).toMatchObject({ withTarget: 1, withoutTarget: 1, sales: { achieved: "800.00", target: "3000.00", percent: "26.67" } });
    expect(targets.collections.percent).toBeNull(); // a zero target (T10)
    const row = (await targetAchievementReport({ month: "2026-12", repId: kamal.id }, null)).rows[0];
    expect([targets.sales.achieved, targets.sales.percent, targets.collections.achieved]).toEqual([row.salesAchieved, row.salesPercent, row.collectionAchieved]);
    await updateTarget(admin, t.id, { expectedUpdatedAt: t.version, salesTarget: "400", collectionTarget: "600" }, meta);
    targets = (await srMonth()).targets;
    expect([targets.sales.percent, targets.collections.percent]).toEqual(["200.00", "50.00"]);
    expect((await srMonth(admin, "2026-11-30")).targets).toMatchObject({ month: "2026-11", withTarget: 0 });
  });

  it("only with sr:VIEW, on the page and in the API", async () => {
    const no = await userWithCustomRole("NO_SR", [["dashboard", "VIEW"], ["sales", "VIEW"]]);
    const yes = await userWithCustomRole("ONLY_SR", [["dashboard", "VIEW"], ["sr", "VIEW"]]);
    expect(((await call(dashboardGet, "/api/v1/dashboard", no)).json.data as DashboardData).srMonth).toBeNull();
    const d = (await call(dashboardGet, "/api/v1/dashboard", yes)).json.data as DashboardData;
    expect(d.srMonth).toMatchObject({ fieldCash: "380.00", commissionPayable: "105.00" });
    expect([d.salesToday, d.overall, d.selfService]).toEqual([null, null, null]);
  });
});

describe("SR self-service: own figures only (M4)", () => {
  it("shows the own rep's cash, commission and targets, nothing of others", async () => {
    const me = await userWithRole("SALES_REPRESENTATIVE");
    await setRepUser(admin, kamal.id, { userId: me.user.id }, meta);
    const mine = { ...me.auth, selfServiceRepId: kamal.id };
    const d = await getDashboard(mine, TODAY);
    expect(d.srMonth).toBeNull();
    expect(d.selfService!.own).toMatchObject({
      fieldCash: "180.00", commissionPayable: "90.00",
      targets: { withTarget: 1, withoutTarget: 0, sales: { achieved: "800.00", target: "400.00", percent: "200.00" }, collections: { achieved: "300.00", target: "600.00", percent: "50.00" } },
    });
    const api = await call(dashboardGet, "/api/v1/dashboard", me);
    expect((api.json.data as DashboardData).selfService!.own).toMatchObject({ fieldCash: "180.00", commissionPayable: "90.00" });
    expect(api.text).not.toContain("Nasir");
    expect(api.text).not.toContain("380.00");

    // A linked login whose role has no sr:VIEW cannot open the SR pages, so the dashboard does not show them either.
    const noSr = await userWithCustomRole("LINKED_NO_SR", [["dashboard", "VIEW"], ["customers", "VIEW"]]);
    expect((await getDashboard({ ...noSr.auth, selfServiceRepId: nasir.id }, TODAY)).selfService!.own).toBeNull();
  });
});

describe("Sales Progress (OD-33)", () => {
  it("always compares with the same days last month, for the whole company, and has no target", async () => {
    const { progress } = await getDashboard(admin, TODAY);
    expect(Object.keys(progress!).sort()).toEqual(["collectionsMonthToDate", "monthToDate", "previousMonthToDate"]);
    expect([Number(progress!.monthToDate), Number(progress!.previousMonthToDate)]).toEqual([1500, 1000]);
  });
});

describe("menus (DELIVERED_PHASE = 5)", () => {
  it("each default role sees Staff, Salary, Reports and SMS & Email as approved", async () => {
    expect(DELIVERED_PHASE).toBe(5);
    const seen: Record<string, string[]> = {};
    for (const code of ROLE_CODES) {
      const auth = code === "SUPER_ADMIN" ? admin : (await userWithRole(code)).auth;
      const items = NAV.filter((i) => can(auth, i.module, "VIEW")).flatMap((i) => [i.label, ...(i.children ?? []).filter((c) => can(auth, c.module, "VIEW")).map((c) => `${i.label} > ${c.label}`)]);
      seen[code] = ["Staff > Employees", "Staff > Salary", "Reports", "SMS & Email"].filter((x) => items.includes(x));
    }
    const all = ["Staff > Employees", "Staff > Salary", "Reports", "SMS & Email"];
    expect(seen).toEqual({
      SUPER_ADMIN: all, ADMIN: all, ACCOUNTANT: all.slice(0, 3), MANAGER: ["Staff > Employees", "Reports", "SMS & Email"],
      SALES_MANAGER: ["Reports", "SMS & Email"], SALES_REPRESENTATIVE: [], DATA_ENTRY_OPERATOR: [],
    });
  });
});
