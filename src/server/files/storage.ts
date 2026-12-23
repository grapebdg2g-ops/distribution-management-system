import "server-only";
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { AppError } from "../errors";

export const uploadRoot = () => path.resolve(/*turbopackIgnore: true*/ process.env.UPLOAD_DIR ?? "./storage/uploads");

const IMAGE_SIGNATURES: { mime: string; ext: string; test: (b: Buffer) => boolean }[] = [
  { mime: "image/png", ext: "png", test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: "image/jpeg", ext: "jpg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/webp", ext: "webp", test: (b) => b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP" },
];

const PDF = { mime: "application/pdf", ext: "pdf", test: (b: Buffer) => b.subarray(0, 5).toString("latin1") === "%PDF-" };

/** An attachment: the images above or a PDF, recognised by content. */
export function detectDocument(buf: Buffer) {
  return [...IMAGE_SIGNATURES, PDF].find((s) => s.test(buf)) ?? null;
}

/** Stores the bytes under a random name (never a name from outside) and waits until they are on the disk. */
export async function saveBytes(folder: string, buf: Buffer, ext: string) {
  const relPath = `${folder}/${randomBytes(16).toString("hex")}.${ext}`;
  await mkdir(path.join(/*turbopackIgnore: true*/ uploadRoot(), folder), { recursive: true });
  await writeFile(safeResolve(relPath), buf, { flag: "wx", mode: 0o600, flush: true });
  return relPath;
}

/** Validate by magic bytes (not the client-supplied type). */
export function detectImage(buf: Buffer) {
  return IMAGE_SIGNATURES.find((s) => s.test(buf)) ?? null;
}

export async function saveImage(folder: string, buf: Buffer, maxBytes: number) {
  if (buf.length === 0) throw new AppError("VALIDATION_ERROR", "File is empty");
  if (buf.length > maxBytes) throw new AppError("VALIDATION_ERROR", `File must be smaller than ${Math.round(maxBytes / 1024)} KB`);
  const kind = detectImage(buf);
  if (!kind) throw new AppError("VALIDATION_ERROR", "Only PNG, JPEG or WebP images are allowed");
  const dir = path.join(/*turbopackIgnore: true*/ uploadRoot(), folder);
  await mkdir(dir, { recursive: true });
  const name = `${randomBytes(12).toString("hex")}.${kind.ext}`;
  await writeFile(path.join(/*turbopackIgnore: true*/ dir, name), buf);
  return { relPath: `${folder}/${name}`, mime: kind.mime };
}

function safeResolve(relPath: string) {
  const full = path.resolve(/*turbopackIgnore: true*/ uploadRoot(), relPath);
  if (!full.startsWith(uploadRoot() + path.sep)) throw new AppError("FORBIDDEN", "Invalid path");
  return full;
}

export async function readStored(relPath: string) {
  const buf = await readFile(safeResolve(relPath));
  return { buf, mime: detectImage(buf)?.mime ?? "application/octet-stream" };
}

export async function removeStored(relPath: string) {
  await unlink(safeResolve(relPath)).catch(() => undefined);
}
