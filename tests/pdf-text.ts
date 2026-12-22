import { inflateSync } from "node:zlib";

/**
 * Text of an uncompressed pdfkit PDF, one string per drawn text (tests only): maps each font's glyph codes back through its ToUnicode
 * table. Bangla comes out in glyph order; Latin text and numbers read normally.
 */
export function pdfTexts(pdf: Buffer): string[] {
  const src = pdf.toString("latin1");
  const obj = (id: string) => new RegExp(`(?:^|\\n)${id} 0 obj([\\s\\S]*?)endobj`).exec(src)?.[1] ?? "";
  const utf16 = (hex: string) => hex.replace(/\s/g, "").match(/.{4}/g)?.map((h) => String.fromCharCode(parseInt(h, 16))).join("") ?? "";
  const maps = new Map<string, Map<number, string>>();
  for (const m of src.matchAll(/\/(F\d+) (\d+) 0 R/g)) {
    if (maps.has(m[1])) continue;
    const cmap = obj(/\/ToUnicode (\d+) 0 R/.exec(obj(m[2]))?.[1] ?? "-");
    const map = new Map<number, string>();
    for (const r of cmap.matchAll(/<([0-9a-f]+)> <([0-9a-f]+)> \[([^\]]*)\]/gi)) [...r[3].matchAll(/<([^>]*)>/g)].forEach((x, i) => map.set(parseInt(r[1], 16) + i, utf16(x[1])));
    maps.set(m[1], map);
  }
  const out: string[] = [];
  for (const block of src.matchAll(/BT\n([\s\S]*?)ET\n/g)) {
    const map = maps.get(/\/(F\d+) /.exec(block[1])?.[1] ?? "");
    const hex = [...block[1].matchAll(/\[([^\]]*)\] TJ/g)].flatMap((t) => [...t[1].matchAll(/<([0-9a-f]+)>/gi)].map((x) => x[1])).join("");
    if (map) out.push((hex.match(/.{4}/g) ?? []).map((h) => map.get(parseInt(h, 16)) ?? "").join(""));
  }
  return out;
}

/** The same for a PDF as it is downloaded: its streams are unpacked first. */
export function downloadedPdfTexts(pdf: Buffer): string[] {
  const src = pdf.toString("latin1");
  let out = "";
  let at = 0;
  for (const m of src.matchAll(/\/Length (\d+)\b[^>]*>>\s*stream\r?\n/g)) {
    const start = m.index + m[0].length;
    if (start < at) continue;
    const end = start + Number(m[1]);
    const packed = /\/FlateDecode/.test(src.slice(src.lastIndexOf("obj", start), start));
    out += src.slice(at, start) + (packed ? inflateSync(pdf.subarray(start, end)).toString("latin1") : src.slice(start, end));
    at = end;
  }
  return pdfTexts(Buffer.from(out + src.slice(at), "latin1"));
}
