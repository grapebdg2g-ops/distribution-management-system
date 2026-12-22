/** Server-safe: turns a customer row into the dialog's form values. */
export function toFormValues(c: { id: string; code: string; name: string; businessName: string | null; mobile: string; email: string | null; address: string | null; area: string | null; areaId?: string | null; type: string; defaultTier: string; creditLimit: { toString(): string } | string; smsOptOut?: boolean; emailOptOut?: boolean }) {
  return { id: c.id, code: c.code, name: c.name, businessName: c.businessName ?? "", mobile: c.mobile, email: c.email ?? "", address: c.address ?? "", area: c.area ?? "", areaId: c.areaId ?? "", type: c.type, defaultTier: c.defaultTier, creditLimit: c.creditLimit.toString(), smsOptOut: !!c.smsOptOut, emailOptOut: !!c.emailOptOut };
}
