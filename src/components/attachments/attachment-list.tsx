"use client";
import { useRef, useState } from "react";
import { FileText, ImageIcon, Paperclip, Trash2, Upload } from "lucide-react";
import { ATTACHMENT_ACCEPT, ATTACHMENT_HINT, ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_FILES, fileSize, type AttachmentEntity, type AttachmentRow } from "@/lib/attachments";
import { api } from "@/lib/api-client";
import { formatDateTime } from "@/lib/dates";
import { useSubmit } from "@/components/forms/use-submit";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";

type Props = { entity: AttachmentEntity; entityId: string; rows: AttachmentRow[]; canAdd: boolean; canRemove: boolean };

/** The files of one document: download, add, and (in a draft) remove. The rights come from the server, which checks them again. */
export function AttachmentList({ entity, entityId, rows, canAdd, canRemove }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [confirm, setConfirm] = useState<AttachmentRow | null>(null);
  const [tooLarge, setTooLarge] = useState<string | null>(null);
  const s = useSubmit();
  const full = rows.length >= ATTACHMENT_MAX_FILES;

  async function upload(f: File) {
    if (input.current) input.current.value = "";
    s.reset(); setTooLarge(null); setConfirm(null);
    if (f.size > ATTACHMENT_MAX_BYTES) { setTooLarge(`${f.name} is larger than 5 MB.`); return; }
    const form = new FormData();
    form.append("entity", entity); form.append("entityId", entityId); form.append("file", f);
    await s.run(() => api("/api/v1/attachments", { form }));
  }

  return (
    <div className="space-y-3 text-sm">
      {(tooLarge ?? s.error) && <Alert tone="error">{tooLarge ?? s.error}</Alert>}
      {rows.length === 0 && <p className="text-zinc-500">No files.</p>}
      {rows.length > 0 && (
        <ul className="divide-y divide-zinc-100" aria-label="Attached files">
          {rows.map((r) => (
            <li key={r.id} className="flex items-center gap-3 py-2">
              {r.mimeType === "application/pdf" ? <FileText className="h-5 w-5 shrink-0 text-brand-700" /> : <ImageIcon className="h-5 w-5 shrink-0 text-brand-700" />}
              <div className="min-w-0 flex-1">
                <a href={`/api/v1/attachments/${r.id}`} download className="block truncate font-medium text-brand-700 hover:underline" title={`Download ${r.fileName}`}>{r.fileName}</a>
                <p className="text-xs text-zinc-500">{fileSize(r.sizeBytes)} · {r.uploadedBy} · {formatDateTime(r.createdAt)}</p>
              </div>
              {canRemove && (confirm?.id === r.id
                ? <span className="flex items-center gap-2">
                    <Button variant="danger" size="sm" loading={s.busy} onClick={() => void s.run(() => api(`/api/v1/attachments/${r.id}`, { method: "DELETE" }), () => setConfirm(null))}>Remove file</Button>
                    <Button variant="outline" size="sm" onClick={() => setConfirm(null)}>Keep</Button>
                  </span>
                : <Button variant="ghost" size="sm" aria-label={`Remove ${r.fileName}`} onClick={() => setConfirm(r)}><Trash2 className="h-4 w-4 text-red-600" /></Button>)}
            </li>
          ))}
        </ul>
      )}
      {canAdd && (
        <div className="flex flex-wrap items-center gap-3">
          <input ref={input} type="file" accept={ATTACHMENT_ACCEPT} className="hidden" aria-label="File to attach" onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
          <Button variant="outline" size="sm" disabled={full} loading={s.busy && !confirm} onClick={() => input.current?.click()}><Upload className="h-4 w-4" />Attach file</Button>
          <span className="text-xs text-zinc-500">{full ? `This document already has ${ATTACHMENT_MAX_FILES} files.` : ATTACHMENT_HINT}{!canRemove && !full && " A file cannot be removed once added."}</span>
        </div>
      )}
    </div>
  );
}

/** For lists without a page of their own for each row (supplier payments). */
export function AttachmentsButton({ title, ...p }: Props & { title: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size="sm" aria-label={`Files of ${title}: ${p.rows.length}`} onClick={() => setOpen(true)}><Paperclip className="h-4 w-4" />{p.rows.length}</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={`Files of ${title}`} footer={<Button variant="outline" onClick={() => setOpen(false)}>Close</Button>}>
        <AttachmentList {...p} />
      </Dialog>
    </>
  );
}
