import "server-only";
import { prisma } from "../../db";
import { D, dec, moneyStr, type Dec } from "@/lib/money";
import { dbDateToISO } from "@/lib/dates";
import { trialBalance } from "./statements";
import { approvalThreshold } from "./reversals";

/**
 * Opening balances review (M6, owner decision D12).
 *
 * Every figure here is worked out from journal entries when the page is opened; nothing is stored (D14).
 *
 *  - Opening entries: the approved imports (source OPENING_BALANCE: opening stock, customer, supplier,
 *    cash & bank) and every journal voucher that touches 3900 Opening Balance Equity (C1: always approved).
 *  - "Net assets brought in" = assets less liabilities carried by those entries. Every opening entry is
 *    balanced against 3900, except the 3900 → Capital transfer, so net assets = 3900 + transferred to capital.
 *  - The position is "verified" when nothing about the opening balances is still waiting for a decision,
 *    the trial balance agrees and net assets equal 3900 plus the amount already moved to Capital. The
 *    3900 → Capital journal voucher is offered only then; it still needs another user's approval (C1).
 */

export type OpeningCategory = "STOCK" | "CUSTOMERS" | "SUPPLIERS" | "MONEY" | "JOURNAL";

export const OPENING_CATEGORY_LABEL: Record<OpeningCategory, string> = {
  STOCK: "Opening stock", CUSTOMERS: "Customer balances", SUPPLIERS: "Supplier balances", MONEY: "Cash, bank and mobile", JOURNAL: "Journal vouchers on 3900",
};

const IMPORT_CATEGORY: Record<string, OpeningCategory> = {
  OPENING_STOCK: "STOCK", CUSTOMER_OPENING_BALANCES: "CUSTOMERS", SUPPLIER_OPENING_BALANCES: "SUPPLIERS", MONEY_ACCOUNT_OPENING_BALANCES: "MONEY",
};

export interface OpeningEntry {
  id: string; entryNo: string; date: string; narration: string; category: OpeningCategory;
  amount: string; status: "POSTED" | "REVERSED"; reversalEntryNo: string | null;
  /** Link to the document behind the entry (the import or the voucher). */
  href: string | null;
  /** The entry can be reversed from this screen (customer, supplier and cash/bank imports only). */
  reversible: boolean; pendingReversalId: string | null; needsApproval: boolean;
}

export async function openingSummary() {
  const equity = await prisma.chartOfAccount.findFirstOrThrow({ where: { systemKey: "OPENING_EQUITY" }, select: { id: true, code: true, name: true } });
  const capital = await prisma.chartOfAccount.findFirstOrThrow({ where: { systemKey: "CAPITAL" }, select: { id: true, code: true, name: true } });

  const entries = await prisma.journalEntry.findMany({
    where: {
      reversalOfId: null,
      OR: [{ source: "OPENING_BALANCE" }, { source: "VOUCHER", lines: { some: { accountId: equity.id } } }],
    },
    include: {
      reversedBy: { select: { entryNo: true } },
      voucher: { select: { id: true } },
      _count: { select: { stockMovements: true } },
    },
    orderBy: [{ date: "asc" }, { entryNo: "asc" }],
  });
  const jobIds = entries.filter((e) => e.source === "OPENING_BALANCE" && e.sourceId).map((e) => e.sourceId!);
  const jobs = new Map((await prisma.importJob.findMany({ where: { id: { in: jobIds } }, select: { id: true, type: true } })).map((j) => [j.id, j.type]));
  const pending = await prisma.approvalRequest.findMany({ where: { type: "REVERSAL", entity: "JournalEntry", status: "PENDING", entityId: { in: entries.map((e) => e.id) } }, select: { id: true, entityId: true } });
  const pendingBy = new Map(pending.map((p) => [p.entityId, p.id]));
  const threshold = await approvalThreshold(prisma);

  const rows: OpeningEntry[] = entries.map((e) => {
    const category: OpeningCategory = e.source === "VOUCHER" ? "JOURNAL" : (IMPORT_CATEGORY[jobs.get(e.sourceId ?? "") ?? ""] ?? (e._count.stockMovements ? "STOCK" : "MONEY"));
    const posted = e.status === "POSTED";
    return {
      id: e.id, entryNo: e.entryNo, date: dbDateToISO(e.date), narration: e.narration, category,
      amount: moneyStr(dec(e.totalDebit.toString())), status: posted ? "POSTED" : "REVERSED", reversalEntryNo: e.reversedBy?.entryNo ?? null,
      href: e.source === "VOUCHER" ? (e.voucher ? `/accounting/vouchers/${e.voucher.id}` : null) : (e.sourceId ? `/products/import/${e.sourceId}` : null),
      reversible: posted && e.source === "OPENING_BALANCE" && category !== "STOCK" && e._count.stockMovements === 0,
      pendingReversalId: pendingBy.get(e.id) ?? null,
      needsApproval: dec(e.totalDebit.toString()).gt(threshold),
    };
  });

  // Totals by category and the net assets they brought in: live entries only (a reversed entry and its
  // reversal cancel out, so leaving out both gives the same figure).
  const live = entries.filter((e) => e.status === "POSTED").map((e) => e.id);
  const lines = await prisma.journalLine.findMany({
    where: { journalEntryId: { in: live } },
    select: { journalEntryId: true, accountId: true, debit: true, credit: true, account: { select: { type: true } } },
  });
  const totals = new Map<OpeningCategory, Dec>();
  let netAssets = new D(0);
  let transferredToCapital = new D(0);
  const categoryOf = new Map(rows.map((r) => [r.id, r.category]));
  for (const l of lines) {
    const dr = dec(l.debit.toString()), cr = dec(l.credit.toString());
    const net = dr.minus(cr);
    if (l.account.type === "ASSET") netAssets = netAssets.plus(net);
    if (l.account.type === "LIABILITY") netAssets = netAssets.plus(net);
    if (l.accountId === capital.id) transferredToCapital = transferredToCapital.plus(cr.minus(dr));
    if (l.accountId === equity.id) {
      const c = categoryOf.get(l.journalEntryId)!;
      totals.set(c, (totals.get(c) ?? new D(0)).plus(cr.minus(dr)));
    }
  }
  const equityBalance = lines.filter((l) => l.accountId === equity.id).reduce((s, l) => s.plus(dec(l.credit.toString())).minus(dec(l.debit.toString())), new D(0));
  // 3900 as it stands in the ledger (all sources), which is what the transfer moves.
  const ledger = await prisma.journalLine.aggregate({ where: { accountId: equity.id }, _sum: { debit: true, credit: true } });
  const equityLedger = dec((ledger._sum.credit ?? 0).toString()).minus(dec((ledger._sum.debit ?? 0).toString()));
  const difference = netAssets.minus(equityBalance).minus(transferredToCapital);

  const goLive = rows.length ? rows[0].date : null;
  const tb = goLive ? await trialBalance(goLive) : null;

  // Anything about the opening balances still waiting for a decision.
  const [pendingImports, pendingVouchers] = await Promise.all([
    prisma.approvalRequest.findMany({ where: { entity: "ImportJob", status: "PENDING" }, select: { entityId: true } })
      .then((r) => prisma.importJob.count({ where: { id: { in: r.map((x) => x.entityId) }, type: { in: Object.keys(IMPORT_CATEGORY) as (keyof typeof IMPORT_CATEGORY)[] as never } } })),
    prisma.voucher.count({ where: { status: "PENDING_APPROVAL", lines: { some: { accountId: equity.id } } } }),
  ]);

  const checks = [
    { key: "pending", ok: pendingImports === 0 && pendingVouchers === 0 && pending.length === 0, label: "Nothing waiting for a decision", detail: `${pendingImports} opening import(s), ${pendingVouchers} journal voucher(s) on ${equity.code} and ${pending.length} reversal(s) waiting` },
    { key: "trial", ok: !tb || tb.balanced, label: "Trial balance agrees", detail: tb ? `As at ${goLive}: debit ${tb.totalDebit}, credit ${tb.totalCredit}` : "No opening entries yet" },
    { key: "agree", ok: difference.isZero(), label: `Net assets brought in equal ${equity.code} plus the amount moved to Capital`, detail: `Difference ${moneyStr(difference)}` },
  ];
  const verified = rows.length > 0 && checks.every((c) => c.ok);

  return {
    equity, capital, threshold: moneyStr(threshold), goLive, entries: rows,
    totals: (Object.keys(OPENING_CATEGORY_LABEL) as OpeningCategory[]).map((c) => ({ category: c, label: OPENING_CATEGORY_LABEL[c], equityEffect: moneyStr(totals.get(c) ?? new D(0)) })),
    netAssets: moneyStr(netAssets), equityBalance: moneyStr(equityLedger), transferredToCapital: moneyStr(transferredToCapital),
    difference: moneyStr(difference), trialBalance: tb, checks, verified,
    /** The 3900 → Capital journal voucher can be prepared (it still needs approval, C1). */
    canTransfer: verified && !equityLedger.isZero(),
  };
}

/** Lines of the 3900 → Capital journal voucher that moves whatever is left on Opening Balance Equity (D12). */
export async function openingTransferPreset() {
  const s = await openingSummary();
  if (!s.canTransfer) return null;
  const amt = dec(s.equityBalance);
  const abs = moneyStr(amt.abs());
  // A credit balance on 3900 (the usual case): Dr 3900 / Cr Capital. A debit balance: the reverse.
  return {
    type: "JOURNAL" as const,
    narration: `Transfer of Opening Balance Equity (${s.equity.code}) to ${s.capital.name}`,
    lines: amt.gt(0)
      ? [{ accountId: s.equity.id, debit: abs, credit: "" }, { accountId: s.capital.id, debit: "", credit: abs }]
      : [{ accountId: s.capital.id, debit: abs, credit: "" }, { accountId: s.equity.id, debit: "", credit: abs }],
  };
}
