"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Pencil } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { EVENT_PLACEHOLDERS, SAMPLE_VALUES, renderTemplate, smsSegments, templateProblems, type MessageEventName } from "@/lib/messaging";

type T = { id: string; event: string; eventLabel: string; channel: string; subject: string; body: string; isActive: boolean };

function preview(event: MessageEventName, text: string) {
  if (templateProblems(event, text).length) return null;
  try { return renderTemplate(text, SAMPLE_VALUES[event]); } catch { return null; }
}

/** Edit a template's text (messaging:EDIT), with the placeholders of its event and a preview with sample values. */
export function TemplateDialog({ template }: { template: T }) {
  const router = useRouter();
  const event = template.event as MessageEventName;
  const [open, setOpen] = useState(false);
  const [subject, setSubject] = useState(template.subject);
  const [body, setBody] = useState(template.body);
  const [isActive, setActive] = useState(template.isActive);
  const s = useSubmit();
  const close = () => { setOpen(false); setSubject(template.subject); setBody(template.body); setActive(template.isActive); s.reset(); };
  const problems = useMemo(() => [...templateProblems(event, body), ...(template.channel === "EMAIL" ? templateProblems(event, subject) : [])], [event, body, subject, template.channel]);
  const text = preview(event, body);
  const seg = text !== null && template.channel === "SMS" ? smsSegments(text) : null;
  const fid = `tpl-${template.id}`;
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)} aria-label={`Edit ${template.eventLabel} ${template.channel} template`}><Pencil className="h-4 w-4" /></Button>
      <Dialog open={open} onClose={close} title={`${template.eventLabel} — ${template.channel === "SMS" ? "SMS" : "e-mail"}`}
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={fid} type="submit" loading={s.busy} disabled={problems.length > 0}>Save</Button></>}>
        <form id={fid} noValidate className="grid gap-4" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api(`/api/v1/messaging/templates/${template.id}`, { method: "PATCH", body: { subject: template.channel === "EMAIL" ? subject : null, body, isActive } }), () => { setOpen(false); s.reset(); router.refresh(); });
        }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          {template.channel === "EMAIL" && <Field label="Subject" htmlFor={`${fid}-s`} error={s.fieldErrors.subject} required><Input id={`${fid}-s`} value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>}
          <Field label="Text" htmlFor={`${fid}-b`} error={s.fieldErrors.body} required hint={`Placeholders: ${EVENT_PLACEHOLDERS[event].map((p) => `{{${p}}}`).join(" ")}`}>
            <Textarea id={`${fid}-b`} rows={template.channel === "SMS" ? 4 : 8} value={body} onChange={(e) => setBody(e.target.value)} />
          </Field>
          <label className="flex items-center gap-2 text-sm text-zinc-700"><input type="checkbox" className="h-4 w-4 accent-brand-700" checked={isActive} onChange={(e) => setActive(e.target.checked)} />Template on (off: this message is not queued)</label>
          {problems.length > 0 && <Alert tone="error">{problems.join(" ")}</Alert>}
          {text !== null && (
            <div>
              <p className="mb-1 text-xs font-medium uppercase text-zinc-500">Preview with sample values</p>
              {template.channel === "EMAIL" && <p className="text-sm"><span className="text-zinc-500">Subject:</span> {preview(event, subject) ?? ""}</p>}
              <p className="whitespace-pre-wrap rounded-lg bg-zinc-50 p-3 text-sm text-zinc-800" data-testid="template-preview">{text}</p>
              {seg && <p className="mt-1 text-xs text-zinc-500">{seg.length} characters, {seg.encoding}: {seg.segments} SMS part{seg.segments === 1 ? "" : "s"}</p>}
            </div>
          )}
        </form>
      </Dialog>
    </>
  );
}
