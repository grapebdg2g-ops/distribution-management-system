import "server-only";
import { prisma } from "../db";
import { AppError } from "../errors";
import { audit } from "../audit";
import type { AuthContext } from "../auth/session";

export type Meta = { ip?: string | null; requestId?: string | null };

/** OD-29 (22-12-2026): an export above its limit is refused with a message, never cut silently. */
export const EXPORT_LIMITS = { csv: 10_000, xlsx: 10_000, pdf: 2_000, print: 2_000 } as const;
export type ExportFormat = keyof typeof EXPORT_LIMITS;

export function assertExportSize(rows: number, format: ExportFormat) {
  const max = EXPORT_LIMITS[format];
  if (rows <= max) return;
  const name = { csv: "CSV", xlsx: "Excel", pdf: "PDF", print: "Print" }[format];
  throw new AppError("BUSINESS_RULE", `${name} takes at most ${max.toLocaleString("en-US")} rows and this has ${rows.toLocaleString("en-US")}. Narrow the filters${max < EXPORT_LIMITS.csv ? ", or use Excel or CSV" : ""}.`, { code: "EXPORT_TOO_LARGE" });
}

/** "Every export audited" (Phase 5 M5): what was exported, by whom, with which filters and how many rows — never the data. */
export async function auditExport(actor: AuthContext, report: string, format: Exclude<ExportFormat, "print">, filters: Record<string, unknown>, rowCount: number, meta: Meta) {
  assertExportSize(rowCount, format);
  const used = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined && v !== null && v !== ""));
  await audit(prisma, { userId: actor.user.id, action: "EXPORT", entity: "Report", entityId: report, after: { report, format: format.toUpperCase(), filters: used, rowCount }, ip: meta.ip, requestId: meta.requestId });
}

/** A list query without paging and sorting, for the audit entry. */
export const exportFilters = <T extends { page?: number; pageSize?: number; sort?: string; dir?: string }>(q: T): Record<string, unknown> => ({ ...q, page: undefined, pageSize: undefined, sort: undefined, dir: undefined });
