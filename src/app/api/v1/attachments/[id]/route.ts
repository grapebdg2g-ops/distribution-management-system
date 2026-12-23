import { handler } from "@/server/http/handler";
import { downloadAttachment, removeAttachment } from "@/server/modules/attachments/service";

/** Always a download, never shown inside a page, so a file cannot run anything in the application. */
export const GET = handler({}, async ({ auth, params, meta }) => {
  const f = await downloadAttachment(auth, params.id, meta);
  const ascii = f.fileName.replace(/[^\w.-]/g, "_");
  const utf8 = encodeURIComponent(f.fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return new Response(new Uint8Array(f.bytes), {
    headers: { "Content-Type": f.mimeType, "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
});

export const DELETE = handler({}, async ({ auth, params, meta }) => removeAttachment(auth, params.id, meta));
