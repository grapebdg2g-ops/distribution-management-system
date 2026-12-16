import { pageAccess } from "@/server/auth/current";
import { voucherFormOptions } from "@/server/modules/accounting/vouchers";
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
  return (
    <>
      <PageHeader title="New voucher" description="Saved as a draft. Post it from the voucher page." />
      <VoucherForm accounts={o.accounts} customers={o.customers} suppliers={o.suppliers}
        initial={{ type, date: todayISO(), narration: "", reference: "", lines: [blank, { ...blank }] }} />
    </>
  );
}
