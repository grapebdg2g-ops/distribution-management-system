/** Files kept with a document (Phase 6 Step 4, OD-45 (a)). The database repeats every limit (migration 20261226000000). */
export const ATTACHMENT_ENTITIES = ["PURCHASE", "SUPPLIER_PAYMENT", "EXPENSE", "INCOME", "VOUCHER"] as const;
export type AttachmentEntity = (typeof ATTACHMENT_ENTITIES)[number];
export const ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
export const ATTACHMENT_MAX_FILES = 5;
export const ATTACHMENT_ACCEPT = "application/pdf,image/jpeg,image/png,image/webp";
export const ATTACHMENT_HINT = `PDF, JPEG, PNG or WebP, at most 5 MB each, ${ATTACHMENT_MAX_FILES} files per document.`;

export type AttachmentRow = { id: string; entityId: string; fileName: string; mimeType: string; sizeBytes: number; uploadedBy: string; createdAt: string };

export const fileSize = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
