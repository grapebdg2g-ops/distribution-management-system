import { pageAccess } from "@/server/auth/current";
import { listRules, commissionRights } from "@/server/modules/sr/commission";
import { repOptions } from "@/server/modules/sr/service";
import { scopeOf } from "@/server/modules/sr/scope";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { formatDate, todayISO } from "@/lib/dates";
import { EndRuleDialog, RuleDialog } from "../commission-actions";
import { CommissionTabs } from "../tabs";

export const metadata = { title: "Commission rules" };

/** G6: rates per SR / DSR and per rep type, with effective dates; managed with sr:EDIT. Not for self-service accounts. */
export default async function CommissionRulesPage() {
  const { auth, allowed } = await pageAccess("sr", "VIEW");
  if (!allowed || scopeOf(auth)) return <AccessDenied />;
  const rights = commissionRights(auth, null);
  const [rules, reps] = await Promise.all([listRules(), rights.manageRules ? repOptions() : Promise.resolve([])]);
  const today = todayISO();
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return (
    <>
      <PageHeader title="Commission" description="Commission rates on net collected sales. An SR / DSR's own rule wins over the default for its type. Rules never overlap; a rule a statement used is never changed, only ended."
        actions={rights.manageRules && <RuleDialog reps={reps} />} />
      <CommissionTabs active="rules" showRules />
      <Card>
        <Table>
          <THead><tr><Th>Applies to</Th><Th align="right">Rate</Th><Th>From</Th><Th>To</Th><Th>Used until</Th><Th>Note</Th><Th>{""}</Th></tr></THead>
          <TBody>
            {rules.length === 0 && <EmptyRow colSpan={7}>No commission rules yet. Statements cannot be calculated for a date without a rule.</EmptyRow>}
            {rules.map((r) => {
              const live = iso(r.effectiveFrom) <= today && (!r.effectiveTo || iso(r.effectiveTo) >= today);
              return (
                <tr key={r.id}>
                  <Td className="text-xs">{r.rep ? `${r.rep.employee.name} (${r.rep.code}, ${r.rep.type})` : <Badge tone="brand">{r.repType} default</Badge>}{live && <Badge tone="green" className="ml-2">in force</Badge>}</Td>
                  <Td align="right" className="font-medium">{r.rate.toString()}%</Td>
                  <Td className="text-xs">{formatDate(r.effectiveFrom)}</Td>
                  <Td className="text-xs">{r.effectiveTo ? formatDate(r.effectiveTo) : "open"}</Td>
                  <Td className="text-xs">{r.usedUntil ? formatDate(r.usedUntil) : "not used"}</Td>
                  <Td className="text-xs">{r.note ?? ""}</Td>
                  <Td align="right">{rights.manageRules && !r.effectiveTo && <EndRuleDialog id={r.id} minDate={r.usedUntil ? formatDate(r.usedUntil) : null} />}</Td>
                </tr>
              );
            })}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
