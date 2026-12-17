import { pageAccess } from "@/server/auth/current";
import { voucherFormOptions } from "@/server/modules/accounting/vouchers";
import { openingTransferPreset } from "@/server/modules/accounting/opening";
import { Alert } from "@/components/ui/alert";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { todayISO } from "@/lib/dates";
import { VoucherForm, type VoucherFormValues } from "../voucher-form";

export const metadata = { title: "New voucher" };

const TYPES = ["RECEIPT", "PAYMENT", "CONTRA", "JOURNAL"] as const;

export default async function NewVoucherPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { allowed } = await pageAccess("accounting", "CREATE");
  if (!allowed) return <AccessDenied />;
  const sp = await searchParams;
  const type = (TYPES as readonly string[]).includes(sp.type ?? "") ? (sp.type as VoucherFormValues["type"]) : "JOURNAL";
  const o = await voucherFormOptions();
  const blank = { accountId: "", debit: "", credit: "", customerId: "", supplierId: "", memo: "" };
  // D12: the 3900 → Capital transfer, prepared from the opening-balances review once it is verified.
  const transfer = sp.preset === "opening-transfer" ? await openingTransferPreset() : null;
  if (transfer) {
    return (
      <>
        <PageHeader title="New voucher" description="Transfer of Opening Balance Equity to Capital. Save the draft, then submit it: another user must approve it." />
        <VoucherForm accounts={o.accounts} customers={o.customers} suppliers={o.suppliers}
          initial={{ type: "JOURNAL", date: todayISO(), narration: transfer.narration, reference: "", lines: transfer.lines.map((l) => ({ ...blank, ...l })) }} />
      </>
    );
  }
  return (
    <>
      <PageHeader title="New voucher" description="Saved as a draft. Post it from the voucher page." />
      {sp.preset === "opening-transfer" && <Alert tone="warning" className="mb-4">The opening balances are not verified yet, so the transfer to Capital is not prepared. Check the opening balances review.</Alert>}
      <VoucherForm accounts={o.accounts} customers={o.customers} suppliers={o.suppliers}
        initial={{ type, date: todayISO(), narration: "", reference: "", lines: [blank, { ...blank }] }} />
    </>
  );
}
