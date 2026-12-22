import Link from "next/link";
import { BarChart3, ExternalLink } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { REPORT_DEFS, REPORT_KEYS, reportAllowed } from "@/server/modules/reports/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";

export const metadata = { title: "Reports" };

/** The report catalogue (P5-Q11): only what the user may open; Phase 3 registers, Phase 4 statements and salary reports are linked. */
export default async function ReportsPage() {
  const { auth, allowed } = await pageAccess("reports");
  if (!allowed) return <AccessDenied />;
  const entries = REPORT_KEYS.filter((k) => reportAllowed(auth, k)).map((k) => ({ href: `/reports/${k}`, linked: false, ...REPORT_DEFS[k] }));
  const linked = [
    can(auth, "sales", "VIEW") && { href: "/sales/registers", title: "Sales registers", about: "Invoices, collections, sales returns and gross profit by invoice." },
    { href: "/accounting/statements", title: "Financial statements", about: "Trial balance, profit and loss, balance sheet, cash flow, ledgers and registers." },
    can(auth, "salary", "VIEW") && { href: "/salary/reports", title: "Salary reports", about: "Payable, payments, history and allowances." },
  ].filter((x) => !!x).map((x) => ({ ...x, group: "In other menus", linked: true }));
  const all = [...entries, ...linked];
  return (
    <>
      <PageHeader title="Reports" description="Worked out from posted documents each time you open one. Export to Excel, PDF or CSV, or print." />
      {[...new Set(all.map((x) => x.group))].map((group) => (
        <section key={group} className="mb-6" aria-label={group}>
          <h2 className="mb-2 text-sm font-semibold text-zinc-700">{group}</h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {all.filter((x) => x.group === group).map((x) => (
              <Link key={x.href} href={x.href} className="group">
                <Card className="h-full p-4 transition-colors group-hover:border-brand-300 group-hover:bg-brand-50/40">
                  <div className="flex items-center gap-2 font-medium text-zinc-900">{x.linked ? <ExternalLink className="h-4 w-4 text-brand-600" aria-hidden /> : <BarChart3 className="h-4 w-4 text-brand-600" aria-hidden />}{x.title}</div>
                  <p className="mt-1 text-sm text-zinc-500">{x.about}</p>
                </Card>
              </Link>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}
