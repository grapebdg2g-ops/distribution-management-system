import Link from "next/link";
import { CheckCircle2, XCircle } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { openingSummary } from "@/server/modules/accounting/opening";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { AccountingReverseDialog } from "../doc-actions";

export const metadata = { title: "Opening balances" };

const n = (v: string) => formatBDT(v);

export default async function OpeningBalancesPage() {
  const { auth, allowed } = await pageAccess("accounting");
  if (!allowed) return <AccessDenied />;
  const s = await openingSummary();
  const canReverse = can(auth, "accounting", "APPROVE");
  const canCreate = can(auth, "accounting", "CREATE");

  return (
    <>
      <PageHeader title="Opening balances"
        description="Everything brought in at go-live: approved imports and journal vouchers on Opening Balance Equity. Worked out from the ledger each time you open this page." />

      <div className="mb-4 grid gap-4 md:grid-cols-3">
        <Card><CardBody><p className="text-sm text-zinc-500">Net assets brought in</p><p className="text-xl font-semibold">{n(s.netAssets)}</p></CardBody></Card>
        <Card><CardBody><p className="text-sm text-zinc-500">{s.equity.code} {s.equity.name}</p><p className="text-xl font-semibold">{n(s.equityBalance)}</p></CardBody></Card>
        <Card><CardBody><p className="text-sm text-zinc-500">Moved to {s.capital.name}</p><p className="text-xl font-semibold">{n(s.transferredToCapital)}</p></CardBody></Card>
      </div>

      <Card className="mb-4">
        <CardHeader title={<span className="flex items-center gap-2">Verification {s.verified ? <Badge tone="green">verified</Badge> : <Badge tone="amber">not verified</Badge>}</span>}
          action={canCreate && s.canTransfer
            ? <Link href="/accounting/vouchers/new?preset=opening-transfer" className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700">Transfer {s.equity.code} to Capital</Link>
            : undefined} />
        <CardBody>
          <ul className="space-y-2">
            {s.checks.map((c) => (
              <li key={c.key} className="flex items-start gap-2 text-sm">
                {c.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 text-green-600" aria-label="Passed" /> : <XCircle className="mt-0.5 h-4 w-4 text-red-600" aria-label="Failed" />}
                <span><span className="font-medium">{c.label}</span><span className="block text-xs text-zinc-500">{c.detail}</span></span>
              </li>
            ))}
          </ul>
          {s.verified && !s.canTransfer && <p className="mt-3 text-sm text-zinc-600">{s.equity.code} is already zero: nothing to transfer.</p>}
          <p className="mt-3 text-xs text-zinc-500">
            The transfer is a journal voucher (Dr {s.equity.code} / Cr {s.capital.code}, or the reverse for a debit balance). Like every journal voucher on {s.equity.code}, another user must approve it.
            Opening stock is corrected only through a stock adjustment.
          </p>
        </CardBody>
      </Card>

      <Card className="mb-4">
        <CardHeader title="Totals by category" />
        <Table>
          <THead><tr><Th>Category</Th><Th align="right">Effect on {s.equity.code} (credit +)</Th></tr></THead>
          <TBody>
            {s.totals.map((t) => <tr key={t.category}><Td>{t.label}</Td><Td align="right">{n(t.equityEffect)}</Td></tr>)}
          </TBody>
        </Table>
      </Card>

      <Card className="mb-4">
        <CardHeader title="Opening entries" />
        <Table>
          <THead><tr><Th>Date</Th><Th>Entry</Th><Th>Category</Th><Th>Narration</Th><Th align="right">Amount</Th><Th>Status</Th><Th /></tr></THead>
          <TBody>
            {s.entries.length === 0 && <EmptyRow colSpan={7}>No opening balances yet. Bring them in with the imports (Products → Import) or a journal voucher on {s.equity.code}.</EmptyRow>}
            {s.entries.map((e) => (
              <tr key={e.id}>
                <Td>{formatDate(e.date)}</Td>
                <Td className="font-mono text-xs">{e.href ? <Link href={e.href} className="text-brand-700 hover:underline">{e.entryNo}</Link> : e.entryNo}</Td>
                <Td>{s.totals.find((t) => t.category === e.category)?.label}</Td>
                <Td className="max-w-md">{e.narration}</Td>
                <Td align="right">{n(e.amount)}</Td>
                <Td>
                  {e.status === "POSTED" ? <Badge tone="green">posted</Badge> : <Badge tone="red">reversed</Badge>}
                  {e.reversalEntryNo && <span className="block text-xs text-zinc-500">by {e.reversalEntryNo}</span>}
                  {e.pendingReversalId && <span className="block text-xs text-amber-700">reversal waiting for approval</span>}
                </Td>
                <Td align="right">
                  {canReverse && e.reversible && !e.pendingReversalId && <AccountingReverseDialog path={`/api/v1/opening-balances/${e.id}/reverse`} what={e.entryNo} needsApproval={e.needsApproval} threshold={s.threshold} />}
                </Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>

      {s.trialBalance && (
        <Card>
          <CardHeader title={`Trial balance at go-live (${formatDate(s.goLive!)})`}
            action={<Link href={`/accounting/statements/trial-balance?asOf=${s.goLive}`} className="text-sm text-brand-700 hover:underline">Open full statement</Link>} />
          {!s.trialBalance.balanced && <Alert tone="error" className="m-3">Debits and credits do not agree.</Alert>}
          <Table>
            <THead><tr><Th>Code</Th><Th>Account</Th><Th align="right">Debit</Th><Th align="right">Credit</Th></tr></THead>
            <TBody>
              {s.trialBalance.lines.map((l) => (
                <tr key={l.id}><Td className="font-mono text-xs">{l.code}</Td><Td>{l.name}</Td><Td align="right">{l.debit !== "0.00" ? n(l.debit) : ""}</Td><Td align="right">{l.credit !== "0.00" ? n(l.credit) : ""}</Td></tr>
              ))}
              <tr className="font-semibold"><Td colSpan={2}>Total</Td><Td align="right">{n(s.trialBalance.totalDebit)}</Td><Td align="right">{n(s.trialBalance.totalCredit)}</Td></tr>
            </TBody>
          </Table>
        </Card>
      )}
    </>
  );
}
