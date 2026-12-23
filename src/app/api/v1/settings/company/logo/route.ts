import { handler } from "@/server/http/handler";
import { AppError } from "@/server/errors";
import { readUploadForm } from "@/server/http/upload";
import { getCompany, LOGO_MAX_BYTES, updateLogo } from "@/server/modules/settings/service";
import { readStored } from "@/server/files/storage";

/** Any signed-in user may view the logo (top bar, printed documents). */
export const GET = handler({ allowDuringPasswordChange: true }, async () => {
  const c = await getCompany();
  if (!c.logoPath) throw new AppError("NOT_FOUND", "No logo uploaded");
  const { buf, mime } = await readStored(c.logoPath);
  return new Response(new Uint8Array(buf), { headers: { "Content-Type": mime, "Cache-Control": "private, max-age=300" } });
});

export const POST = handler({ permission: ["settings", "EDIT"] }, async ({ req, auth, meta }) => {
  const form = await readUploadForm(req, LOGO_MAX_BYTES);
  const file = form.get("file");
  if (!(file instanceof File)) throw new AppError("VALIDATION_ERROR", "Choose an image file");
  const c = await updateLogo(auth, Buffer.from(await file.arrayBuffer()), meta);
  return { logoPath: c.logoPath };
});

export const DELETE = handler({ permission: ["settings", "EDIT"] }, async ({ auth, meta }) => {
  await updateLogo(auth, null, meta);
  return { logoPath: null };
});
