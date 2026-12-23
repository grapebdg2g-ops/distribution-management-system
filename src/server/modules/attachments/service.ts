import "server-only";
import { createHash } from "node:crypto";
import { ATTACHMENT_ENTITIES, ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_FILES, type AttachmentEntity, type AttachmentRow } from "@/lib/attachments";
import type { Action, Module } from "@/lib/permissions";
import { audit } from "../../audit";
import { can, type AuthContext } from "../../auth/session";
import { prisma, withTx, type Db, type Tx } from "../../db";
import { AppError } from "../../errors";
import { detectDocument, readStored, removeStored, saveBytes } from "../../files/storage";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * OD-46 (a): who may see the document sees its files; who may create or edit it adds files. No permission of its own.
 * A file is removed only while the document is a draft, by who may edit it; the last three kinds never have a draft.
 */
const RULES: Record<AttachmentEntity, { module: Module; audit: string; add: (a: AuthContext) => boolean; remove: Action | null; status: (db: Db, id: string) => Promise<{ status: string } | null> }> = {
  PURCHASE: { module: "purchases", audit: "Purchase", add: (a) => can(a, "purchases", "CREATE") || can(a, "purchases", "EDIT"), remove: "EDIT",
    status: (db, id) => db.purchase.findUnique({ where: { id }, select: { status: true } }) },
  VOUCHER: { module: "accounting", audit: "Voucher", add: (a) => can(a, "accounting", "CREATE") || can(a, "accounting", "EDIT"), remove: "EDIT",
    status: (db, id) => db.voucher.findUnique({ where: { id }, select: { status: true } }) },
  SUPPLIER_PAYMENT: { module: "purchases", audit: "PurchasePayment", add: (a) => can(a, "purchases", "POST"), remove: null,
    status: (db, id) => db.purchasePayment.findUnique({ where: { id }, select: { status: true } }) },
  EXPENSE: { module: "accounting", audit: "Expense", add: (a) => can(a, "accounting", "CREATE") && can(a, "accounting", "POST"), remove: null,
    status: (db, id) => db.expense.findUnique({ where: { id }, select: { status: true } }) },
  INCOME: { module: "accounting", audit: "Income", add: (a) => can(a, "accounting", "CREATE") && can(a, "accounting", "POST"), remove: null,
    status: (db, id) => db.income.findUnique({ where: { id }, select: { status: true } }) },
};

const denied = () => new AppError("FORBIDDEN", "You do not have permission to perform this action");
const isEntity = (v: unknown): v is AttachmentEntity => ATTACHMENT_ENTITIES.includes(v as AttachmentEntity);
const mayView = (a: AuthContext, e: AttachmentEntity) => !a.selfServiceRepId && can(a, RULES[e].module, "VIEW");

export function attachmentRights(actor: AuthContext, entity: AttachmentEntity, status: string) {
  const r = RULES[entity], view = mayView(actor, entity);
  return { canAdd: view && r.add(actor), canRemove: view && r.remove !== null && status === "DRAFT" && can(actor, r.module, r.remove) };
}

/** For users who may see none of the documents: refused before anything else. */
export function assertAnyAttachmentRight(actor: AuthContext) {
  if (!ATTACHMENT_ENTITIES.some((e) => mayView(actor, e))) throw denied();
}

/** Refuses before anything is looked up, so an answer never tells whether a document or file exists. */
function assertMayView(actor: AuthContext, entity: unknown): asserts entity is AttachmentEntity {
  assertAnyAttachmentRight(actor);
  if (!isEntity(entity)) throw new AppError("VALIDATION_ERROR", "Unknown kind of document");
  if (!mayView(actor, entity)) throw denied();
}

export async function listAttachments(actor: AuthContext, entity: unknown, entityIds: string[]): Promise<AttachmentRow[]> {
  assertMayView(actor, entity);
  if (!entityIds.length) return [];
  const rows = await prisma.attachment.findMany({ where: { entity, entityId: { in: entityIds } }, include: { uploader: { select: { fullName: true } } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  return rows.map((r) => ({ id: r.id, entityId: r.entityId, fileName: r.fileName, mimeType: r.mimeType, sizeBytes: r.sizeBytes, uploadedBy: r.uploader.fullName, createdAt: r.createdAt.toISOString() }));
}

/** The name as given, without folders, control and direction marks, and always with the ending of the type that was found. */
export function cleanFileName(raw: string, ext: string): string {
  const base = raw.normalize("NFC").split(/[/\\]/).pop()!.replace(/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, "").trim();
  const given = /\.([A-Za-z0-9]{1,8})$/.exec(base);
  const fits = given && (given[1].toLowerCase() === ext || (ext === "jpg" && given[1].toLowerCase() === "jpeg"));
  const stem = [...(fits ? base.slice(0, given.index) : base).replace(/[. ]+$/, "")].slice(0, 70).join("") || "file";
  return `${stem}.${fits ? given[1] : ext}`;
}

export async function addAttachment(actor: AuthContext, entity: unknown, entityId: unknown, file: { name: string; bytes: Buffer }, meta: Meta) {
  assertMayView(actor, entity);
  const r = RULES[entity];
  if (!r.add(actor)) throw denied();
  if (typeof entityId !== "string" || !entityId || !(await r.status(prisma, entityId))) throw new AppError("NOT_FOUND", "Document not found");
  if (!file.bytes.length) throw new AppError("VALIDATION_ERROR", "File is empty");
  if (file.bytes.length > ATTACHMENT_MAX_BYTES) throw new AppError("VALIDATION_ERROR", "The file is larger than 5 MB");
  const kind = detectDocument(file.bytes);
  if (!kind) throw new AppError("VALIDATION_ERROR", "Only PDF, JPEG, PNG or WebP files are allowed");
  if ((await prisma.attachment.count({ where: { entity, entityId } })) >= ATTACHMENT_MAX_FILES) throw new AppError("BUSINESS_RULE", `A document holds at most ${ATTACHMENT_MAX_FILES} files`);

  const data = { fileName: cleanFileName(file.name, kind.ext), mimeType: kind.mime, sizeBytes: file.bytes.length, sha256: createHash("sha256").update(file.bytes).digest("hex") };
  // The file first: a row never points to a file that was not written. If the row is refused, the file goes again.
  const storagePath = await saveBytes("attachments", file.bytes, kind.ext);
  try {
    return await withTx(async (tx) => {
      const a = await tx.attachment.create({ data: { entity, entityId, storagePath, uploadedBy: actor.user.id, ...data } });
      await audit(tx, { userId: actor.user.id, action: "ADD_ATTACHMENT", entity: r.audit, entityId, after: { attachmentId: a.id, ...data }, ...meta });
      return { id: a.id, fileName: a.fileName };
    });
  } catch (e) {
    await removeStored(storagePath);
    throw e;
  }
}

async function find(actor: AuthContext, id: string) {
  assertAnyAttachmentRight(actor);
  const a = await prisma.attachment.findUnique({ where: { id } });
  // A file of a document the user may not see is answered like one that does not exist.
  if (!a || !isEntity(a.entity) || !mayView(actor, a.entity)) throw new AppError("NOT_FOUND", "File not found");
  return { ...a, entity: a.entity };
}

export async function downloadAttachment(actor: AuthContext, id: string, meta: Meta) {
  const a = await find(actor, id);
  const stored = await readStored(a.storagePath).catch(() => null);
  if (!stored || createHash("sha256").update(stored.buf).digest("hex") !== a.sha256) {
    console.error(`[attachments] ${a.id} is missing or changed on the disk`);
    throw new AppError("CONFLICT", "This file is missing or was changed on the server. Tell your administrator: it can be restored from a backup.");
  }
  await audit(prisma, { userId: actor.user.id, action: "DOWNLOAD_ATTACHMENT", entity: RULES[a.entity].audit, entityId: a.entityId, after: { attachmentId: a.id, fileName: a.fileName }, ...meta });
  return { bytes: stored.buf, fileName: a.fileName, mimeType: a.mimeType };
}

export async function removeAttachment(actor: AuthContext, id: string, meta: Meta) {
  const a = await find(actor, id);
  const r = RULES[a.entity];
  if (r.remove === null) throw new AppError("BUSINESS_RULE", "A posted document keeps its files");
  if (!can(actor, r.module, r.remove)) throw denied();
  if ((await r.status(prisma, a.entityId))?.status !== "DRAFT") throw new AppError("BUSINESS_RULE", "A posted document keeps its files");
  await withTx(async (tx) => { // posted meanwhile: the database refuses
    await tx.attachment.delete({ where: { id } });
    await audit(tx, { userId: actor.user.id, action: "REMOVE_ATTACHMENT", entity: r.audit, entityId: a.entityId, before: { attachmentId: id, fileName: a.fileName, mimeType: a.mimeType, sizeBytes: a.sizeBytes, sha256: a.sha256 }, ...meta });
  });
  await removeStored(a.storagePath);
  return { id };
}

export type RemovedFile = { fileName: string; storagePath: string };

/** Deleting a draft: its rows go in the same transaction; call removeFiles once that has been committed. */
export async function removeAllAttachments(tx: Tx, entity: AttachmentEntity, entityId: string): Promise<RemovedFile[]> {
  const files = await tx.attachment.findMany({ where: { entity, entityId }, select: { fileName: true, storagePath: true } });
  if (files.length) await tx.attachment.deleteMany({ where: { entity, entityId } });
  return files;
}

export async function removeFiles(files: RemovedFile[]) {
  for (const f of files) await removeStored(f.storagePath);
}
