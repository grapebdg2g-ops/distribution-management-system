"use client";
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/form";
import { DateInput } from "@/components/ui/date-input";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { ProductPicker, type ProductOption } from "@/components/forms/product-picker";
import { ConfirmAction } from "@/components/forms/confirm-action";

/** Add or change a customer's special price for one product (audited on the server). */
export function SpecialPriceDialog({ customerId, initial }: { customerId: string; initial?: { productId: string; name: string; price: string; validFrom: string; validTo: string } }) {
  const [open, setOpen] = useState(false);
  const [product, setProduct] = useState<{ id: string; name: string } | null>(initial ? { id: initial.productId, name: initial.name } : null);
  const [price, setPrice] = useState(initial?.price ?? "");
  const [from, setFrom] = useState(initial?.validFrom ?? "");
  const [to, setTo] = useState(initial?.validTo ?? "");
  const s = useSubmit();
  const close = () => { setOpen(false); s.reset(); if (!initial) { setProduct(null); setPrice(""); setFrom(""); setTo(""); } };
  const fid = `sp-${initial?.productId ?? "new"}`;
  return (
    <>
      {initial ? <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Edit</Button> : <Button size="sm" variant="outline" onClick={() => setOpen(true)}><Plus className="h-4 w-4" />Special price</Button>}
      <Dialog open={open} onClose={close} title={initial ? `Special price: ${initial.name}` : "New special price"} footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={fid} type="submit" loading={s.busy}>Save</Button></>}>
        <form id={fid} noValidate className="grid gap-4" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api(`/api/v1/customers/${customerId}/prices`, { method: "POST", body: { productId: product?.id ?? "", price, validFrom: from, validTo: to } }), close);
        }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <Field label="Product" htmlFor={`${fid}-prod`} error={s.fieldErrors.productId} required>
            {product ? <div id={`${fid}-prod`} className="flex items-center justify-between rounded-lg border border-zinc-200 px-3 py-2 text-sm"><span>{product.name}</span>{!initial && <Button size="sm" variant="ghost" type="button" onClick={() => setProduct(null)}>Change</Button>}</div>
              : <ProductPicker onPick={(p: ProductOption) => setProduct({ id: p.id, name: `${p.name} (${p.code})` })} placeholder="Search product" />}
          </Field>
          <Field label="Special price (৳)" htmlFor={`${fid}-p`} error={s.fieldErrors.price} required><Input id={`${fid}-p`} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Valid from" htmlFor={`${fid}-vf`} error={s.fieldErrors.validFrom} hint="Blank = always"><DateInput id={`${fid}-vf`} aria-label="Valid from" value={from} onChange={setFrom} /></Field>
            <Field label="Valid to" htmlFor={`${fid}-vt`} error={s.fieldErrors.validTo} hint="Blank = no end"><DateInput id={`${fid}-vt`} aria-label="Valid to" value={to} onChange={setTo} /></Field>
          </div>
        </form>
      </Dialog>
    </>
  );
}

export function RemoveSpecialPrice({ customerId, productId, name }: { customerId: string; productId: string; name: string }) {
  return <ConfirmAction size="sm" variant="ghost" icon={<Trash2 className="h-4 w-4" />} label="Remove" title={`Remove the special price for ${name}?`} message="Invoices and orders will use the tier price again." path={`/api/v1/customers/${customerId}/prices/${productId}`} method="DELETE" confirmLabel="Remove" danger />;
}
