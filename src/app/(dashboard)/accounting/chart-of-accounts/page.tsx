import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { accountTree } from "@/server/modules/accounting/coa";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { formatBDT } from "@/lib/money";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { PrintButton } from "../../purchases/purchase-actions";
import { AccountDialog } from "./account-dialog";

export const metadata = { title: "Chart of Accounts" };

const TYPE_TONE = { ASSET: "blue", LIABILITY: "amber", EQUITY: "brand", INCOME: "green", EXPENSE: "red" } as const;

/** Chart of Accounts (Phase 4, M1; owner decisions D3, C5). Balances are derived from the journal. */
export default async function ChartOfAccountsPage() {
  const { auth, allowed } = await pageAccess("accounting");
  if (!allowed) return <AccessDenied />;
  const rows = await accountTree();
  const canEdit = can(auth, "accounting", "EDIT");
  const canDelete = can(auth, "accounting", "DELETE");
  const groups = rows.filter((r) => r.isGroup && r.isActive).map((r) => ({ id: r.id, code: r.code, name: r.name, type: r.type }));
  return (
    <>
      <PageHeader title="Chart of Accounts"
        description="Account balances are worked out from posted entries and can never be typed in. System accounts can only be renamed; an account with postings keeps its code, type and group."
        actions={<div className="flex gap-2 print:hidden">{can(auth, "accounting", "PRINT") && <PrintButton />}{canEdit && <AccountDialog groups={groups} />}</div>} />
      <Card>
        <Table>
          <THead><tr><Th>Code</Th><Th>Account</Th><Th>Type</Th><Th align="right">Balance</Th><Th>Status</Th>{(canEdit || canDelete) && <Th align="right" className="print:hidden">Actions</Th>}</tr></THead>
          <TBody>
            {rows.map((r) => (
              <tr key={r.id} className={r.isGroup ? "bg-zinc-50/60" : undefined}>
                <Td className="font-mono text-xs">{r.code}</Td>
                <Td>
                  <span style={{ paddingLeft: `${r.depth * 1.25}rem` }} className={r.isGroup ? "font-semibold" : undefined}>{r.name}</span>
                  {r.isSystem && !r.isGroup && <Badge className="ml-2" tone="gray">system</Badge>}
                  {r.moneyAccount && <Badge className="ml-2" tone="blue">money</Badge>}
                </Td>
                <Td><Badge tone={TYPE_TONE[r.type as keyof typeof TYPE_TONE]}>{r.type.toLowerCase()}</Badge></Td>
                <Td align="right" className={r.isGroup ? "font-semibold tabular-nums" : "tabular-nums"}>{formatBDT(r.balance)}</Td>
                <Td>{r.isActive ? <Badge tone="green">active</Badge> : <Badge tone="gray">inactive</Badge>}</Td>
                {(canEdit || canDelete) && (
                  <Td align="right" className="print:hidden">
                    <div className="flex justify-end gap-1">
                      {canEdit && <AccountDialog groups={groups.filter((g) => g.type === r.type && g.id !== r.id)} account={{ id: r.id, code: r.code, name: r.name, parentId: r.parentId, isGroup: r.isGroup, isSystem: r.isSystem, posted: r.posted }} />}
                      {canEdit && !r.isSystem && !r.moneyAccount && (r.isActive
                        ? <ConfirmAction size="sm" variant="ghost" label="Deactivate" title={`Deactivate ${r.code} ${r.name}?`} path={`/api/v1/accounts/${r.id}/deactivate`}
                            message="It will no longer be offered for new entries. Its history stays. Only possible when the balance is zero." />
                        : <ConfirmAction size="sm" variant="ghost" label="Activate" title={`Activate ${r.code} ${r.name}?`} path={`/api/v1/accounts/${r.id}/activate`} message="It will be offered for new entries again." />)}
                      {canDelete && !r.isSystem && !r.posted && !r.hasChildren && !r.moneyAccount && (
                        <ConfirmAction size="sm" variant="ghost" danger label="Delete" title={`Delete ${r.code} ${r.name}?`} method="DELETE" path={`/api/v1/accounts/${r.id}`}
                          message="This account was never used, so it can be removed completely." />
                      )}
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
