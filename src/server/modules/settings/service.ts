import "server-only";
import { z } from "zod";
import { prisma, withTx, type Db } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { can, type AuthContext } from "../../auth/session";
import { ensureSequences, reconfigureSequence } from "../../posting/numbering";
import { saveImage, removeStored } from "../../files/storage";
import { SETTINGS, isSettingKey, settingDefaults, type SettingGroup, type SettingKey, type SettingsMap } from "@/lib/settings-registry";
import { companySchema, financialYearSchema, sequenceSchema } from "@/lib/validation/settings";
import { isoToDbDate, dbDateToISO } from "@/lib/dates";

type Meta = { ip?: string | null; requestId?: string | null };

// ---------------- Company ----------------
export async function getCompany(db: Db = prisma) {
  const c = await db.company.findFirst();
  if (!c) throw new AppError("INTERNAL", "Company profile missing. Run the database seed.");
  return c;
}

export async function updateCompany(actor: AuthContext, input: z.input<typeof companySchema>, meta: Meta) {
  const data = companySchema.parse(input);
  return withTx(async (tx) => {
    const before = await getCompany(tx);
    const after = await tx.company.update({ where: { id: before.id }, data });
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "Company", entityId: before.id, before, after, ...meta });
    return after;
  });
}

export const LOGO_MAX_BYTES = 1024 * 1024;

export async function updateLogo(actor: AuthContext, file: Buffer | null, meta: Meta) {
  const company = await getCompany();
  const saved = file ? await saveImage("logo", file, LOGO_MAX_BYTES) : null;
  const after = await withTx(async (tx) => {
    const c = await tx.company.update({ where: { id: company.id }, data: { logoPath: saved?.relPath ?? null } });
    await audit(tx, { userId: actor.user.id, action: file ? "UPLOAD_LOGO" : "REMOVE_LOGO", entity: "Company", entityId: company.id, ...meta });
    return c;
  });
  if (company.logoPath) await removeStored(company.logoPath);
  return after;
}

// ---------------- Key/value settings ----------------
export async function getSettings(db: Db = prisma): Promise<SettingsMap> {
  const rows = await db.systemSetting.findMany();
  const values = settingDefaults() as Record<string, unknown>;
  for (const r of rows) {
    if (!isSettingKey(r.key)) continue;
    const parsed = SETTINGS[r.key].schema.safeParse(r.value);
    if (parsed.success) values[r.key] = parsed.data;
  }
  return values as SettingsMap;
}

/** Admin-only settings (decision Q10): role Admin or Super Admin, holding settings:APPROVE. */
export function isAdminRole(actor: AuthContext) {
  return (actor.user.roleCode === "ADMIN" || actor.user.roleCode === "SUPER_ADMIN") && can(actor, "settings", "APPROVE");
}

export async function getSetting<K extends SettingKey>(key: K, db: Db = prisma): Promise<SettingsMap[K]> {
  return (await getSettings(db))[key];
}

export async function updateSettings(actor: AuthContext, values: Record<string, unknown>, meta: Meta) {
  const entries = Object.entries(values);
  if (!entries.length) throw new AppError("VALIDATION_ERROR", "No settings supplied");
  const parsed: [SettingKey, unknown][] = [];
  const fieldErrors: Record<string, string[]> = {};
  for (const [key, raw] of entries) {
    if (!isSettingKey(key)) {
      fieldErrors[key] = ["Unknown setting"];
      continue;
    }
    const def = SETTINGS[key];
    if ("sensitive" in def && def.sensitive && !can(actor, "settings", "APPROVE")) {
      throw forbidden(`"${def.label}" is a sensitive setting and requires Admin approval rights`);
    }
    if ("adminOnly" in def && def.adminOnly && !isAdminRole(actor)) {
      throw forbidden(`"${def.label}" can be changed only by an Admin or Super Admin`);
    }
    if ("unavailable" in def && def.unavailable) {
      fieldErrors[key] = [def.unavailable];
      continue;
    }
    const r = def.schema.safeParse(raw);
    if (!r.success) fieldErrors[key] = r.error.issues.map((i) => i.message);
    else parsed.push([key, r.data]);
  }
  if (Object.keys(fieldErrors).length) throw new AppError("VALIDATION_ERROR", "Some settings are invalid", { fieldErrors });

  return withTx(async (tx) => {
    const before = await getSettings(tx);
    const changed: Record<string, { from: unknown; to: unknown }> = {};
    for (const [key, value] of parsed) {
      if (JSON.stringify(before[key]) === JSON.stringify(value)) continue;
      await tx.systemSetting.upsert({
        where: { key },
        create: { key, value: value as never, group: SETTINGS[key].group, updatedById: actor.user.id },
        update: { value: value as never, updatedById: actor.user.id },
      });
      changed[key] = { from: before[key], to: value };
    }
    // VAT accounts are only postable while VAT is enabled.
    if ("vat.enabled" in changed) {
      const enabled = changed["vat.enabled"].to === true;
      await tx.chartOfAccount.updateMany({ where: { systemKey: { in: ["VAT_INPUT", "VAT_OUTPUT"] } }, data: { isActive: enabled } });
    }
    if (Object.keys(changed).length) {
      await audit(tx, { userId: actor.user.id, action: "UPDATE_SETTINGS", entity: "SystemSetting", before: Object.fromEntries(Object.entries(changed).map(([k, v]) => [k, v.from])), after: Object.fromEntries(Object.entries(changed).map(([k, v]) => [k, v.to])), ...meta });
    }
    return { changed: Object.keys(changed) };
  });
}

export function settingsByGroup(group: SettingGroup) {
  return (Object.keys(SETTINGS) as SettingKey[]).filter((k) => SETTINGS[k].group === group);
}

// ---------------- Financial years ----------------
export async function listFinancialYears() {
  const fys = await prisma.financialYear.findMany({ orderBy: { startDate: "desc" }, include: { _count: { select: { journalEntries: true } } } });
  return fys.map((f) => ({
    id: f.id, name: f.name, startDate: dbDateToISO(f.startDate), endDate: dbDateToISO(f.endDate),
    isCurrent: f.isCurrent, isClosed: f.isClosed, entries: f._count.journalEntries,
  }));
}

export async function createFinancialYear(actor: AuthContext, input: z.input<typeof financialYearSchema>, meta: Meta) {
  const data = financialYearSchema.parse(input);
  return withTx(async (tx) => {
    const start = isoToDbDate(data.startDate);
    const end = isoToDbDate(data.endDate);
    const overlap = await tx.financialYear.findFirst({ where: { startDate: { lte: end }, endDate: { gte: start } } });
    if (overlap) throw new AppError("CONFLICT", `Overlaps with ${overlap.name}`, { fieldErrors: { startDate: [`Overlaps with ${overlap.name}`] } });
    const days = (end.getTime() - start.getTime()) / 86400000 + 1;
    if (days > 550) throw rule("A financial year cannot be longer than 18 months");
    const hasAny = (await tx.financialYear.count()) > 0;
    const fy = await tx.financialYear.create({ data: { name: data.name, startDate: start, endDate: end, isCurrent: !hasAny } });
    await ensureSequences(tx, fy);
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "FinancialYear", entityId: fy.id, after: data, ...meta });
    return fy;
  });
}

export async function setCurrentFinancialYear(actor: AuthContext, id: string, meta: Meta) {
  return withTx(async (tx) => {
    const fy = await tx.financialYear.findUnique({ where: { id } });
    if (!fy) throw notFound("Financial year");
    if (fy.isClosed) throw rule("A closed financial year cannot be made current");
    await tx.financialYear.updateMany({ where: { isCurrent: true }, data: { isCurrent: false } });
    await tx.financialYear.update({ where: { id }, data: { isCurrent: true } });
    await audit(tx, { userId: actor.user.id, action: "SET_CURRENT", entity: "FinancialYear", entityId: id, ...meta });
    return { id };
  });
}

export async function currentFinancialYear(db: Db = prisma) {
  return db.financialYear.findFirst({ where: { isCurrent: true } });
}

// ---------------- Document numbering ----------------
export async function listSequences(financialYearId: string) {
  return prisma.documentSequence.findMany({ where: { financialYearId }, orderBy: { docType: "asc" } });
}

export async function updateSequence(actor: AuthContext, id: string, input: z.input<typeof sequenceSchema>, meta: Meta) {
  const data = sequenceSchema.parse(input);
  return withTx(async (tx) => {
    const { before, after } = await reconfigureSequence(tx, id, data);
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "DocumentSequence", entityId: id, before, after, ...meta });
    return after;
  });
}
