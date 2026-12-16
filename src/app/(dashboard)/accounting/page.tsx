import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { listMoneyAccounts } from "@/server/modules/accounting/money-accounts";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td } from "@/components/ui/table";
import { formatBDT, sum } from "@/lib/money";
import { NAV } from "@/lib/nav";

export const metadata = { title: "Accounting" };

/** Accounting overview: cash & bank position and the accounting screens. */
export default async function AccountingPage() {
  const { allowed } = await pageAccess("accounting");
  if (!allowed) return <AccessDenied />;
  const accounts = (await listMoneyAccounts()).filter((a) => a.isActive);
  const links = (NAV.find((n) => n.href === "/accounting")?.children ?? []).filter((c) => c.href !== "/accounting");
  return (
    <>
      <PageHeader title="Accounting" description="Vouchers, expenses, income, statements and period control. Every figure is worked out from posted entries." />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Cash & bank position" />
          <Table>
            <THead><tr><Th>Account</Th><Th align="right">Balance</Th></tr></THead>
            <TBody>
              {accounts.map((a) => <tr key={a.id}><Td>{a.name}</Td><Td align="right" className="tabular-nums">{formatBDT(a.balance)}</Td></tr>)}
              <tr><Td className="font-semibold">Total</Td><Td align="right" className="font-semibold tabular-nums">{formatBDT(sum(accounts.map((a) => a.balance)))}</Td></tr>
            </TBody>
          </Table>
        </Card>
        <Card>
          <CardHeader title="Screens" />
          <ul className="divide-y divide-zinc-100">
            {links.map((l) => <li key={l.href}><Link className="block px-4 py-2.5 text-sm text-brand-700 hover:bg-brand-50" href={l.href}>{l.label}</Link></li>)}
          </ul>
        </Card>
      </div>
    </>
  );
}
