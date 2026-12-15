"use client";
import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { useSubmit } from "@/components/forms/use-submit";

type Opt = { id: string; name: string };
type CategoryOpt = Opt & { children: Opt[] };

// ───────────────────────────── Product ─────────────────────────────

export type ProductValues = {
  code: string; sku: string; barcode: string; name: string; description: string;
  categoryId: string; subcategoryId: string; brandId: string; unitId: string;
  purchasePrice: string; wholesalePrice: string; retailPrice: string; minStock: string; status: string;
};
const emptyProduct: ProductValues = {
  code: "", sku: "", barcode: "", name: "", description: "", categoryId: "", subcategoryId: "", brandId: "", unitId: "",
  purchasePrice: "0", wholesalePrice: "0", retailPrice: "0", minStock: "0", status: "ACTIVE",
};

export function ProductDialog({ product, categories, brands, units, unitLocked }: {
  product?: ProductValues & { id: string }; categories: CategoryOpt[]; brands: Opt[]; units: (Opt & { shortName: string })[]; unitLocked?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const initial = product ?? emptyProduct;
  const [v, setV] = useState<ProductValues>(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  const set = (k: keyof ProductValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  const subs = categories.find((c) => c.id === v.categoryId)?.children ?? [];
  const formId = `product-${product?.id ?? "new"}`;
  const err = s.fieldErrors;
  return (
    <>
      {product
        ? <Button variant="ghost" size="sm" onClick={() => setOpen(true)} aria-label={`Edit ${product.name}`}><Pencil className="h-4 w-4" /></Button>
        : <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New product</Button>}
      <Dialog open={open} onClose={close} size="lg" title={product ? `Edit ${product.name}` : "New product"} footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={formId} type="submit" loading={s.busy}>{product ? "Save changes" : "Create product"}</Button></>}>
        <form id={formId} noValidate className="grid gap-4 sm:grid-cols-3" onSubmit={(e) => {
          e.preventDefault();
          const body = { ...v, subcategoryId: v.subcategoryId || null, brandId: v.brandId || null };
          void s.run(() => api(product ? `/api/v1/products/${product.id}` : "/api/v1/products", { method: product ? "PATCH" : "POST", body }), close);
        }}>
          {s.error && <Alert tone="error" className="sm:col-span-3">{s.error}</Alert>}
          <Field label="Product name" htmlFor={`${formId}-name`} error={err.name} required className="sm:col-span-2"><Input id={`${formId}-name`} value={v.name} onChange={set("name")} /></Field>
          <Field label="Code" htmlFor={`${formId}-code`} error={err.code} hint={product ? undefined : "Blank = next code (P00001…)"}><Input id={`${formId}-code`} value={v.code} onChange={set("code")} /></Field>
          <Field label="Category" htmlFor={`${formId}-cat`} error={err.categoryId} required>
            <Select id={`${formId}-cat`} value={v.categoryId} onChange={(e) => setV({ ...v, categoryId: e.target.value, subcategoryId: "" })}>
              <option value="">Select category</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Subcategory" htmlFor={`${formId}-sub`} error={err.subcategoryId}>
            <Select id={`${formId}-sub`} value={v.subcategoryId} onChange={set("subcategoryId")} disabled={!subs.length}>
              <option value="">{subs.length ? "None" : "No subcategories"}</option>
              {subs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Brand" htmlFor={`${formId}-brand`} error={err.brandId}>
            <Select id={`${formId}-brand`} value={v.brandId} onChange={set("brandId")}>
              <option value="">No brand</option>
              {brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
          <Field label="Unit" htmlFor={`${formId}-unit`} error={err.unitId} required hint={unitLocked ? "Locked: stock has moved" : undefined}>
            <Select id={`${formId}-unit`} value={v.unitId} onChange={set("unitId")} disabled={unitLocked}>
              <option value="">Select unit</option>
              {units.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.shortName})</option>)}
            </Select>
          </Field>
          <Field label="SKU" htmlFor={`${formId}-sku`} error={err.sku}><Input id={`${formId}-sku`} value={v.sku} onChange={set("sku")} /></Field>
          <Field label="Barcode" htmlFor={`${formId}-bc`} error={err.barcode}><Input id={`${formId}-bc`} value={v.barcode} onChange={set("barcode")} /></Field>
          <Field label="Purchase price (৳)" htmlFor={`${formId}-pp`} error={err.purchasePrice} required hint="List price; stock cost is the weighted average"><Input id={`${formId}-pp`} inputMode="decimal" value={v.purchasePrice} onChange={set("purchasePrice")} /></Field>
          <Field label="Wholesale price (৳)" htmlFor={`${formId}-wp`} error={err.wholesalePrice} required><Input id={`${formId}-wp`} inputMode="decimal" value={v.wholesalePrice} onChange={set("wholesalePrice")} /></Field>
          <Field label="Retail price (৳)" htmlFor={`${formId}-rp`} error={err.retailPrice} required><Input id={`${formId}-rp`} inputMode="decimal" value={v.retailPrice} onChange={set("retailPrice")} /></Field>
          <Field label="Minimum stock" htmlFor={`${formId}-min`} error={err.minStock} hint="Low-stock alert level"><Input id={`${formId}-min`} inputMode="decimal" value={v.minStock} onChange={set("minStock")} /></Field>
          <Field label="Status" htmlFor={`${formId}-st`}>
            <Select id={`${formId}-st`} value={v.status} onChange={set("status")}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option></Select>
          </Field>
          <Field label="Description" htmlFor={`${formId}-desc`} error={err.description} className="sm:col-span-3"><Textarea id={`${formId}-desc`} rows={2} value={v.description} onChange={set("description")} /></Field>
        </form>
      </Dialog>
    </>
  );
}

// ───────────────────────────── Simple masters ─────────────────────────────

type FieldDef = { key: string; label: string; required?: boolean; type?: "text" | "checkbox" | "status" | "parent"; hint?: string };

/** Create / edit dialog for small master records (category, brand, unit). */
export function MasterDialog({ resource, noun, fields, record, parents }: {
  resource: "categories" | "brands" | "units"; noun: string; fields: FieldDef[];
  record?: Record<string, string | boolean | null> & { id: string }; parents?: Opt[];
}) {
  const initial = Object.fromEntries(fields.map((f) => [f.key, record?.[f.key] ?? (f.type === "checkbox" ? false : f.type === "status" ? "ACTIVE" : "")]));
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<Record<string, string | boolean | null>>(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  const formId = `${resource}-${record?.id ?? "new"}`;
  return (
    <>
      {record
        ? <Button variant="ghost" size="sm" onClick={() => setOpen(true)} aria-label={`Edit ${String(record.name)}`}><Pencil className="h-4 w-4" /></Button>
        : <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New {noun}</Button>}
      <Dialog open={open} onClose={close} size="sm" title={record ? `Edit ${noun}` : `New ${noun}`} footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={formId} type="submit" loading={s.busy}>Save</Button></>}>
        <form id={formId} noValidate className="space-y-4" onSubmit={(e) => {
          e.preventDefault();
          const body = { ...v, ...(v.parentId === "" ? { parentId: null } : {}) };
          void s.run(() => api(record ? `/api/v1/${resource}/${record.id}` : `/api/v1/${resource}`, { method: record ? "PATCH" : "POST", body }), close);
        }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          {fields.map((f) => {
            const id = `${formId}-${f.key}`;
            if (f.type === "checkbox") return <Checkbox key={f.key} label={f.label} checked={!!v[f.key]} onChange={(e) => setV({ ...v, [f.key]: e.target.checked })} />;
            if (f.type === "status") return (
              <Field key={f.key} label={f.label} htmlFor={id}><Select id={id} value={String(v[f.key])} onChange={(e) => setV({ ...v, [f.key]: e.target.value })}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option></Select></Field>
            );
            if (f.type === "parent") return (
              <Field key={f.key} label={f.label} htmlFor={id} error={s.fieldErrors[f.key]} hint={f.hint}>
                <Select id={id} value={String(v[f.key] ?? "")} onChange={(e) => setV({ ...v, [f.key]: e.target.value })}>
                  <option value="">None (main category)</option>
                  {(parents ?? []).filter((p) => p.id !== record?.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              </Field>
            );
            return <Field key={f.key} label={f.label} htmlFor={id} error={s.fieldErrors[f.key]} required={f.required} hint={f.hint}><Input id={id} value={String(v[f.key] ?? "")} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} /></Field>;
          })}
        </form>
      </Dialog>
    </>
  );
}

export function DeleteRecord({ path, name, what }: { path: string; name: string; what: string }) {
  return (
    <ConfirmAction
      label="" size="sm" variant="ghost" danger icon={<Trash2 className="h-4 w-4" aria-label={`Delete ${name}`} />}
      title={`Delete ${what}?`} confirmLabel="Delete" method="DELETE" path={path}
      message={<>“{name}” will be removed. Records already in use cannot be deleted; set them inactive instead.</>}
    />
  );
}
