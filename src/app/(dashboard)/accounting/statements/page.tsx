import Link from "next/link";
import { BookOpen, FileSpreadsheet, Landmark, Scale, TrendingUp, Wallet, Truck, ListOrdered, Waves } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { REPORTS, type ReportKey } from "@/server/modules/accounting/reports";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";

export const metadata = { title: "Statements" };

const ABOUT: Record<ReportKey, { text: string; Icon: typeof BookOpen }> = {
  "trial-balance": { text: "Every account's debit or credit balance on a date; the two columns must agree.", Icon: Scale },
  "general-ledger": { text: "All entries of one account with a running balance, linked to their documents.", Icon: BookOpen },
  "profit-loss": { text: "Sales, cost of sales, gross profit, other income, expenses and net profit for a period.", Icon: TrendingUp },
  "balance-sheet": { text: "Assets, liabilities and equity on a date, including profit not yet closed.", Icon: Landmark },
  "cash-flow": { text: "Money in and out by operating, investing and financing activity; anything else shown as unclassified.", Icon: Waves },
  cashbook: { text: "Day-by-day receipts and payments of one cash, bank or mobile account.", Icon: Wallet },
  "cash-position": { text: "Balance of every cash, bank and mobile account on a date.", Icon: Wallet },
  "supplier-statement": { text: "A supplier's purchases, returns and payments with the running amount owed.", Icon: Truck },
  "voucher-register": { text: "Posted and reversed vouchers in a period.", Icon: ListOrdered },
  "expense-register": { text: "Expenses in a period, by category and account.", Icon: FileSpreadsheet },
  "income-register": { text: "Other income in a period, by category and account.", Icon: FileSpreadsheet },
};

/** Accounting → Statements (D17): worked out from posted entries; CSV export and browser print. */
export default async function StatementsPage() {
  const { auth, allowed } = await pageAccess("reports");
  if (!allowed) return <AccessDenied />;
  const keys = (Object.keys(REPORTS) as ReportKey[]).filter((k) => (k !== "general-ledger" && k !== "cashbook") || can(auth, "accounting", "VIEW"));
  return (
    <>
      <PageHeader title="Statements" description="Every figure is worked out from posted journal entries when you open the statement. Export to CSV or print to PDF from each one." />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {keys.map((k) => {
          const { text, Icon } = ABOUT[k];
          return (
            <Link key={k} href={`/accounting/statements/${k}`} className="group">
              <Card className="h-full p-4 transition-colors group-hover:border-brand-300 group-hover:bg-brand-50/40">
                <div className="flex items-center gap-2 font-medium text-zinc-900"><Icon className="h-4 w-4 text-brand-600" />{REPORTS[k]}</div>
                <p className="mt-1 text-sm text-zinc-500">{text}</p>
              </Card>
            </Link>
          );
        })}
      </div>
    </>
  );
}
