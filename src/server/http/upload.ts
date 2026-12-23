import "server-only";
import type { NextRequest } from "next/server";
import { AppError } from "../errors";

/**
 * Reads a form with one file, and stops as soon as more arrives than the file may hold, whatever the sender announced:
 * the server never keeps a larger body in memory.
 */
export async function readUploadForm(req: NextRequest, maxFileBytes: number): Promise<FormData> {
  const limit = maxFileBytes + 64 * 1024; // room for the other fields and the form's own lines
  const tooLarge = () => new AppError("VALIDATION_ERROR", `The file is larger than ${Math.round(maxFileBytes / 1048576)} MB`);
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
  try {
    return await new Response(new Blob(parts), { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData();
  } catch {
    throw new AppError("VALIDATION_ERROR", "Choose a file");
  }
}
