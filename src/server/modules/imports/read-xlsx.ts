import "server-only";
import { Worker } from "node:worker_threads";
import { unzipSync, zipSync } from "fflate";
import { IMPORT_LIMITS } from "@/lib/imports";

/**
 * Reads the first sheet of an .xlsx without letting the file hold up the server (Phase 6 Step 7). A workbook is a zip archive:
 * a file of a few KB can unpack to gigabytes, or name a cell a million rows down, and the reader builds every cell in between.
 * So it is unpacked here up to a limit, and read in a thread of its own with a limit of time and memory; one at a time.
 */
const MAX_UNPACKED = 60 * 1024 * 1024; // far more than the allowed rows ever need
const MAX_PARTS = 1000;
const MAX_MS = 10_000;
const MAX_HEAP_MB = 512;

export class WorkbookTooLarge extends Error {}

/** One row that is not empty, with its place in the sheet (0 = first). */
export type SheetRow = { index: number; cells: unknown[] };

/** The same workbook with nothing in it that is larger than it says: unpacked within the limit, then packed again. */
function repack(file: Buffer): Uint8Array {
  let size = 0, parts = 0;
  const content = unzipSync(file, { filter: (f) => {
    size += f.originalSize;
    if (++parts > MAX_PARTS || size > MAX_UNPACKED) throw new WorkbookTooLarge();
    return true;
  } });
  return zipSync(content, { level: 0 });
}

// Text, not a file of its own, so that it runs the same from the build, the tests and the worker process.
const READER = `
const { parentPort, workerData } = require("node:worker_threads");
const { createRequire } = require("node:module");
const { readSheet } = createRequire(workerData.root)("read-excel-file/node");
readSheet(Buffer.from(workerData.file), 1, { parseNumber: (s) => s }).then((grid) => {
  const rows = [];
  for (let index = 0; index < grid.length && rows.length < workerData.maxRows; index++) {
    if (grid[index].some((v) => v !== null && v !== undefined && String(v).trim() !== "")) rows.push({ index, cells: grid[index] });
  }
  parentPort.postMessage(rows);
});`;

function read(file: Uint8Array): Promise<SheetRow[]> {
  return new Promise((resolve, reject) => {
    const w = new Worker(READER, {
      eval: true, env: {}, stdout: true, stderr: true,
      // The heading and one row more than allowed, so that "too many rows" is still noticed.
      workerData: { file, root: `${process.cwd()}/package.json`, maxRows: IMPORT_LIMITS.maxRows + 2 },
      resourceLimits: { maxOldGenerationSizeMb: MAX_HEAP_MB },
    });
    const timer = setTimeout(() => { reject(new WorkbookTooLarge()); void w.terminate(); }, MAX_MS);
    w.once("message", (rows: SheetRow[]) => { resolve(rows); void w.terminate(); });
    w.once("error", (e: NodeJS.ErrnoException) => reject(e.code === "ERR_WORKER_OUT_OF_MEMORY" ? new WorkbookTooLarge() : e));
    w.once("exit", () => { clearTimeout(timer); reject(new Error("The reader stopped")); });
  });
}

let last: Promise<unknown> = Promise.resolve();

export async function readFirstSheet(file: Buffer): Promise<SheetRow[]> {
  const packed = repack(file);
  const mine = last.then(() => read(packed));
  last = mine.catch(() => undefined);
  return mine;
}
