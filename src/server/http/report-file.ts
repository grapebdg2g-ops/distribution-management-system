import "server-only";
import { reportXlsx } from "../reports/xlsx";
import { reportPdf } from "../reports/pdf";
import type { ReportStamp, ReportTable } from "../reports/types";

const TYPES = { xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pdf: "application/pdf" } as const;

/** A download made in memory: never stored on the server, never cached. */
export const fileResponse = (body: Buffer, type: keyof typeof TYPES, name: string) =>
  new Response(new Uint8Array(body), { headers: { "Content-Type": TYPES[type], "Content-Disposition": `attachment; filename="${name.replace(/[^\w.-]/g, "_")}.${type}"`, "Cache-Control": "no-store" } });

export const reportFile = async (t: ReportTable, s: ReportStamp, type: keyof typeof TYPES) =>
  fileResponse(type === "xlsx" ? await reportXlsx(t, s) : await reportPdf(t, s), type, t.fileName);
