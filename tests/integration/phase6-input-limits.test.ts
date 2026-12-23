/** Phase 6 Step 7: nothing a user sends can hold up the server: bodies are cut off, workbooks are opened within limits. */
import { beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { strToU8 } from "fflate";
import { IMPORT_LIMITS } from "@/lib/imports";
import { POST as LOGIN } from "@/app/api/v1/auth/login/route";
import { POST as IMPORT } from "@/app/api/v1/imports/route";
import { POST as LOGO } from "@/app/api/v1/settings/company/logo/route";
import { POST as CATEGORY } from "@/app/api/v1/categories/route";
import { parseSpreadsheet } from "@/server/modules/imports/parse";
import { cell, HEAD, workbook as book } from "../files";
import { ctx } from "../http";
import { freshDb, superAdmin } from "../helpers";

const parse = (b: Buffer) => parseSpreadsheet("PRODUCT_CATEGORIES", "a.xlsx", b);

/** The longest time in which the server could answer nobody else. */
async function blockedWhile(work: Promise<unknown>) {
  let last = performance.now(), worst = 0;
  const t = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; }, 10);
  await work.catch(() => undefined);
  clearInterval(t);
  return worst;
}

describe("Excel files", () => {
  it("reads an ordinary one, with the row numbers of the sheet", async () => {
    const r = await parse(book(`${HEAD}<row r="2">${cell("A2", "Tea")}</row><row r="5">${cell("A5", "Rice")}</row>`));
    expect(r.rows).toEqual([{ row: 2, raw: { name: "Tea" } }, { row: 5, raw: { name: "Rice" } }]);
    // A sheet formatted down to the last row is ordinary too.
    expect((await parse(book(`${HEAD}<row r="2">${cell("A2", "Tea")}</row><row r="1048576"><c r="A1048576" s="1"/></row>`))).rows).toHaveLength(1);
  });

  it("notices one row too many", async () => {
    const rows = (n: number) => HEAD + Array.from({ length: n }, (_, i) => `<row r="${i + 2}">${cell(`A${i + 2}`, `n${i}`)}</row>`).join("");
    expect((await parse(book(rows(IMPORT_LIMITS.maxRows)))).rows).toHaveLength(IMPORT_LIMITS.maxRows);
    await expect(parse(book(rows(IMPORT_LIMITS.maxRows + 1)))).rejects.toThrow("At most 5000 rows");
  });

  it("refuses a small file that unpacks to a very large one, also when it lies about its size", async () => {
    const big = book(HEAD, { "xl/media/a.bin": new Uint8Array(200 * 1024 * 1024) });
    expect(big.length).toBeLessThan(IMPORT_LIMITS.maxBytes);
    await expect(parse(big)).rejects.toThrow("too large once it is opened");
    // The same with "10 bytes" written wherever the size stands.
    const lie = Buffer.from(big), size = Buffer.alloc(4);
    size.writeUInt32LE(200 * 1024 * 1024);
    for (let at = lie.indexOf(size); at >= 0; at = lie.indexOf(size, at + 4)) lie.writeUInt32LE(10, at);
    const before = process.memoryUsage().rss;
    await parse(lie).catch(() => undefined);
    expect(process.memoryUsage().rss - before).toBeLessThan(150 * 1024 * 1024);
  });

  it("refuses a sheet with a cell far away, and goes on answering others meanwhile", async () => {
    const far = parse(book(`${HEAD}<row r="1048576">${cell("XFD1048576", "x")}</row>`));
    const ordinary = parse(book(`${HEAD}<row r="2">${cell("A2", "Tea")}</row>`)); // waits its turn
    expect(await blockedWhile(far)).toBeLessThan(1000);
    await expect(far).rejects.toThrow("too large once it is opened");
    expect((await ordinary).rows).toHaveLength(1);
  }, 60_000);
});

describe("request bodies", () => {
  let who: Awaited<ReturnType<typeof superAdmin>>;
  beforeAll(async () => { await freshDb(); who = await superAdmin(); });

  /** Sends without announcing a length, and counts how much was taken. */
  async function send(route: (r: NextRequest, c: ReturnType<typeof ctx>) => Promise<Response>, url: string, type: string, start = "") {
    let taken = 0;
    const body = new ReadableStream<Uint8Array>({ pull(c) {
      if (taken >= 50 * 1024 * 1024) return c.close();
      const part = taken ? new Uint8Array(65536).fill(97) : strToU8(start || " ");
      taken += part.length;
      c.enqueue(part);
    } });
    const init = { method: "POST", body, duplex: "half", headers: { host: "localhost:3000", "content-type": type, cookie: `dms_session=${who.token}`, "x-csrf-token": who.csrf, "idempotency-key": `limit-${url}` } };
    const res = await route(new NextRequest(`http://localhost:3000${url}`, init as ConstructorParameters<typeof NextRequest>[1]), ctx());
    return { status: res.status, message: ((await res.json()) as { error: { message: string } }).error.message, taken };
  }
  const MB = 1024 * 1024, form = "multipart/form-data; boundary=x", file = `--x\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\n\r\n`;

  it.each([
    ["sign-in, open to everybody", LOGIN, "/api/v1/auth/login", "application/json", '{"username":"', 0.2, "The request is too large"],
    ["any other request", CATEGORY, "/api/v1/categories", "application/json", '{"name":"', 2.2, "The request is too large"],
    ["import", IMPORT, "/api/v1/imports", form, file, 5.3, "The file is larger than 5 MB"],
    ["logo", LOGO, "/api/v1/settings/company/logo", form, file, 1.3, "The file is larger than 1 MB"],
  ] as const)("%s: cut off", async (_what, route, url, type, start, mb, message) => {
    const r = await send(route as Parameters<typeof send>[0], url, type, start);
    expect(r).toMatchObject({ status: 422, message });
    expect(r.taken).toBeLessThan(mb * MB);
  });
});
