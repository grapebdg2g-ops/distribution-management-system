import "server-only";
import type { NextRequest } from "next/server";
import { AppError } from "../errors";

/**
 * Reads the body, and stops as soon as more arrives than `limit`, whatever the sender announced: the server never keeps a
 * larger body in memory.
 */
export async function readLimited(req: Pick<NextRequest, "headers" | "body">, limit: number, tooLarge = () => new AppError("VALIDATION_ERROR", "The request is too large")): Promise<Blob> {
  if (Number(req.headers.get("content-length") ?? 0) > limit) throw tooLarge();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  const reader = req.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { await reader.cancel().catch(() => undefined); throw tooLarge(); }
    parts.push(value as Uint8Array<ArrayBuffer>);
  }
  return new Blob(parts);
}

/** A form with one file. */
export async function readUploadForm(req: NextRequest, maxFileBytes: number): Promise<FormData> {
  const size = maxFileBytes >= 1048576 ? `${Math.round(maxFileBytes / 1048576)} MB` : `${Math.round(maxFileBytes / 1024)} KB`;
  // Room for the other fields and the form's own lines.
  const body = await readLimited(req, maxFileBytes + 64 * 1024, () => new AppError("VALIDATION_ERROR", `The file is larger than ${size}`));
  try {
    return await new Response(body, { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData();
  } catch {
    throw new AppError("VALIDATION_ERROR", "Choose a file");
  }
}
