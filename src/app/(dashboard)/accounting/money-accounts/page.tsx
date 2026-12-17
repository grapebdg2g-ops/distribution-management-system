import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listMoneyAccounts } from "@/server/modules/accounting/money-accounts";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { formatBDT } from "@/lib/money";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { MoneyAccountDialog } from "./money-account-dialog";

export const metadata = { title: "Money Accounts" };

const KIND = { CASH: "Cash", BANK: "Bank", MOBILE_BANKING: "Mobile banking", OTHER: "Other" } as const;

/** Cash, bank and mobile-banking accounts (Phase 4, M2; decision D4). Balances come from the journal. */
export default async function MoneyAccountsPage() {
  const { auth, allowed } = await pageAccess("accounting");
  if (!allowed) return <AccessDenied />;
  const rows = await listMoneyAccounts();
  const canEdit = can(auth, "accounting", "EDIT");
  return (
    <>
      <PageHeader title="Money Accounts"
        description="Cash boxes, bank accounts and mobile wallets. Each has its own ledger account; move money between them with a Contra voucher. Opening balances are imported under Data Import."
        actions={canEdit ? <MoneyAccountDialog /> : undefined} />
      <Card>
        <Table>
          <THead><tr><Th>Ledger</Th><Th>Name</Th><Th>Kind</Th><Th>Bank / branch</Th><Th>Account no.</Th><Th align="right">Balance</Th><Th>Status</Th>{canEdit && <Th align="right">Actions</Th>}</tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={8}>No money accounts.</EmptyRow>}
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="font-mono text-xs">{r.coaCode}</Td>
                <Td className="font-medium">{r.name}</Td>
                <Td>{KIND[r.kind as keyof typeof KIND]}</Td>
                <Td className="text-xs">{[r.bankName, r.branch].filter(Boolean).join(", ")}</Td>
                <Td className="font-mono text-xs">{r.maskedNumber}</Td>
                <Td align="right" className="tabular-nums">{formatBDT(r.balance)}</Td>
                <Td>{r.isActive ? <Badge tone="green">active</Badge> : <Badge tone="gray">inactive</Badge>}</Td>
                {canEdit && (
                  <Td align="right">
                    <div className="flex justify-end gap-1">
                      <MoneyAccountDialog account={{ id: r.id, name: r.name, kind: r.kind, bankName: r.bankName ?? "", branch: r.branch ?? "", accountNumber: r.accountNumber ?? "" }} />
                      {!r.isMainCash && (r.isActive
                        ? <ConfirmAction size="sm" variant="ghost" label="Deactivate" title={`Deactivate ${r.name}?`} path={`/api/v1/money-accounts/${r.id}/deactivate`} message="Only possible when the balance is zero. Its history stays." />
                        : <ConfirmAction size="sm" variant="ghost" label="Activate" title={`Activate ${r.name}?`} path={`/api/v1/money-accounts/${r.id}/activate`} message="It will be offered for payments and receipts again." />)}
                    </div>
                  </Td>
                )}
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
