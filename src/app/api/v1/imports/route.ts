import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { readUploadForm } from "@/server/http/upload";
import { AppError } from "@/server/errors";
import { IMPORT_LIMITS } from "@/lib/imports";
import { listImports, uploadImport } from "@/server/modules/imports/service";

const q = listQuery.extend({ type: z.string().optional(), status: z.string().optional() });

export const GET = handler({ permission: ["imports", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listImports(query);
  return paged(rows, total, query);
});

/** multipart/form-data: type, date (opening imports), file (.xlsx / .csv). Validates and stores a preview. */
export const POST = handler({ permission: ["imports", "CREATE"] }, async ({ req, auth, meta }) => {
  const form = await readUploadForm(req, IMPORT_LIMITS.maxBytes);
  const file = form.get("file");
  if (!(file instanceof File)) throw new AppError("VALIDATION_ERROR", "Choose a file", { fieldErrors: { file: ["Choose a file"] } });
  return uploadImport(auth, {
    type: String(form.get("type") ?? ""),
    date: (form.get("date") as string | null) || null,
    fileName: file.name,
    buf: Buffer.from(await file.arrayBuffer()),
  }, meta);
});
