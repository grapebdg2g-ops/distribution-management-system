import { z } from "zod";
import { ATTACHMENT_MAX_BYTES } from "@/lib/attachments";
import { AppError } from "@/server/errors";
import { handler } from "@/server/http/handler";
import { readUploadForm } from "@/server/http/upload";
import { addAttachment, assertAnyAttachmentRight, listAttachments } from "@/server/modules/attachments/service";

const q = z.object({ entity: z.string().max(40).default(""), entityId: z.string().max(40).default("") });

/** The rights depend on the kind of document, so the service checks them (OD-46). */
export const GET = handler({ query: q }, async ({ auth, query }) => listAttachments(auth, query.entity, query.entityId ? [query.entityId] : []));

export const POST = handler({}, async ({ req, auth, meta }) => {
  assertAnyAttachmentRight(auth); // before a file is accepted
  const form = await readUploadForm(req, ATTACHMENT_MAX_BYTES);
  const file = form.get("file");
  if (!(file instanceof File)) throw new AppError("VALIDATION_ERROR", "Choose a file");
  return addAttachment(auth, form.get("entity"), form.get("entityId"), { name: file.name, bytes: Buffer.from(await file.arrayBuffer()) }, meta);
});
