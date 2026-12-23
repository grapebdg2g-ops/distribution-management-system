/**
 * Phase 6 Step 4 (H4, OD-45 (a), OD-46 (a); migration 20261226000000_phase6_attachments): files kept with a document.
 * Services and routes, the rights of every kind, the database's own rules, and db:verify.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { ATTACHMENT_ENTITIES, ATTACHMENT_MAX_BYTES, type AttachmentEntity } from "@/lib/attachments";
import { attestTx, prisma, withTx } from "@/server/db";
import type { AuthContext } from "@/server/auth/session";
import { recordExpenseIncome } from "@/server/modules/accounting/expenses";
import { createVoucher, deleteVoucher, postVoucher } from "@/server/modules/accounting/vouchers";
import { addAttachment, attachmentRights, cleanFileName, downloadAttachment, listAttachments, removeAttachment } from "@/server/modules/attachments/service";
import { createPurchase, deletePurchase, postPurchase, recordSupplierPayment } from "@/server/modules/purchases/service";
import { createRep } from "@/server/modules/sr/service";
import { GET as LIST, POST } from "@/app/api/v1/attachments/route";
import { DELETE, GET as DOWNLOAD } from "@/app/api/v1/attachments/[id]/route";
import { INSTALLATION_CHECKS, runChecks } from "../../scripts/verify-ledgers";
import { PDF, PNG } from "../files";
import { freshDb, fundAccount, makeProduct, meta, superAdmin, userWithCustomRole, userWithRole } from "../helpers";
import { ctx, req } from "../http";
import { ownerDb } from "../owner-db";

type Who = { auth: AuthContext; token: string; csrf: string };
const UPLOADS = path.resolve(process.env.UPLOAD_DIR!);
const MIGRATION = "prisma/migrations/20261226000000_phase6_attachments/migration.sql";
const DATE = "2026-12-01";
let sa: Who;
let supplierId: string, productId: string, cashId: string, expenseCat: string, incomeCat: string, accounts: string[];
const docs = {} as Record<AttachmentEntity, string>; // one document of every kind; purchase and voucher are drafts

const draftPurchase = async () => (await createPurchase(sa.auth, { date: DATE, supplierId, items: [{ productId, qty: "1", rate: "100" }] }, meta)).id;
const draftVoucher = async () => (await createVoucher(sa.auth, { type: "JOURNAL", date: DATE, narration: "Test", lines: [{ accountId: accounts[0], debit: "10" }, { accountId: accounts[1], credit: "10" }] }, meta)).id;
const add = (entity: AttachmentEntity, id: string, name = "bill.pdf", bytes = PDF, who = sa) => addAttachment(who.auth, entity, id, { name, bytes }, meta);
const stored = async (id: string) => path.join(UPLOADS, (await prisma.attachment.findUniqueOrThrow({ where: { id } })).storagePath);
const onDisk = () => { try { return readdirSync(path.join(UPLOADS, "attachments")).length; } catch { return 0; } };
const fileCheck = async () => (await runChecks(process.env.DATABASE_URL!)).find((r) => r.name === INSTALLATION_CHECKS[1].name)!;
/** An upload as the browser sends it. */
function upload(who: Who, fields: Record<string, string>, bytes: Buffer | null, name = "bill.pdf", headers: Record<string, string> = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  if (bytes) form.append("file", new File([new Uint8Array(bytes)], name, { type: "text/html" })); // the announced type is not believed
  return POST(new NextRequest("http://localhost:3000/api/v1/attachments", { method: "POST", body: form, headers: { host: "localhost:3000", cookie: `dms_session=${who.token}`, "x-csrf-token": who.csrf, ...headers } }), ctx());
}

beforeAll(async () => {
  await freshDb();
  rmSync(UPLOADS, { recursive: true, force: true });
  sa = await superAdmin();
  supplierId = (await prisma.supplier.create({ data: { code: "S1", companyName: "Karim Traders", mobile: "01711111111" } })).id;
  productId = (await makeProduct({ name: "Soap" })).id;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cashId, "100000");
  accounts = (await prisma.chartOfAccount.findMany({ where: { type: "EXPENSE", isGroup: false, systemKey: null, isActive: true }, orderBy: { code: "asc" }, take: 2 })).map((a) => a.id);
  const coa = await prisma.expenseCategory.findFirstOrThrow({ where: { isActive: true } });
  expenseCat = coa.id;
  incomeCat = (await prisma.incomeCategory.findFirstOrThrow({ where: { isActive: true } })).id;
  docs.PURCHASE = await draftPurchase();
  docs.VOUCHER = await draftVoucher();
  docs.SUPPLIER_PAYMENT = (await recordSupplierPayment(sa.auth, { supplierId, date: DATE, moneyAccountId: cashId, amount: "100" }, meta)).id;
  docs.EXPENSE = (await recordExpenseIncome(sa.auth, "EXPENSE", { date: DATE, categoryId: expenseCat, moneyAccountId: cashId, amount: "50" }, meta)).id;
  docs.INCOME = (await recordExpenseIncome(sa.auth, "INCOME", { date: DATE, categoryId: incomeCat, moneyAccountId: cashId, amount: "50" }, meta)).id;
});

describe("adding and downloading", () => {
  it("keeps a file with every kind of document, writes the audit log, and gives back the same bytes", async () => {
    for (const entity of ATTACHMENT_ENTITIES) {
      const res = await upload(sa, { entity, entityId: docs[entity] }, PDF, "চালান ১২.pdf");
      const { data } = await res.json();
      expect(res.status, JSON.stringify(data)).toBe(200);
      const row = await prisma.attachment.findUniqueOrThrow({ where: { id: data.id } });
      expect(row).toMatchObject({ entity, entityId: docs[entity], fileName: "চালান ১২.pdf", mimeType: "application/pdf", sizeBytes: PDF.length, sha256: createHash("sha256").update(PDF).digest("hex"), uploadedBy: sa.auth.user.id });
      expect(row.storagePath).toMatch(/^attachments\/[0-9a-f]{32}\.pdf$/);
      expect(statSync(path.join(UPLOADS, row.storagePath)).mode & 0o777).toBe(0o600);

      const got = await DOWNLOAD(req(`/api/v1/attachments/${row.id}`, sa), ctx({ id: row.id }));
      expect(Buffer.from(await got.arrayBuffer()).equals(PDF)).toBe(true);
      expect(got.headers.get("content-disposition")).toBe(`attachment; filename="________.pdf"; filename*=UTF-8''${encodeURIComponent("চালান ১২.pdf")}`);
      expect([got.headers.get("content-type"), got.headers.get("x-content-type-options"), got.headers.get("cache-control")]).toEqual(["application/pdf", "nosniff", "private, no-store"]);
      const log = await prisma.auditLog.findMany({ where: { entityId: docs[entity], action: { in: ["ADD_ATTACHMENT", "DOWNLOAD_ATTACHMENT"] } }, orderBy: { createdAt: "asc" } });
      expect(log.map((l) => l.action)).toEqual(["ADD_ATTACHMENT", "DOWNLOAD_ATTACHMENT"]);
      expect(log[0].after).toMatchObject({ attachmentId: row.id, fileName: "চালান ১২.pdf", sha256: row.sha256 });
    }
    expect((await fileCheck()).problems).toEqual([]);
  });

  it("recognises the type by content and gives the name the right ending", async () => {
    const id = await draftPurchase();
    const png = await add("PURCHASE", id, "invoice.exe", PNG);
    expect(png.fileName).toBe("invoice.exe.png");
    expect((await prisma.attachment.findUniqueOrThrow({ where: { id: png.id } })).mimeType).toBe("image/png");
    for (const [name, bytes] of [["page.pdf", Buffer.from("<html><script>alert(1)</script></html>")], ["a.png", Buffer.from("MZ\x90\x00")], ["x.svg", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")]] as const) {
      await expect(add("PURCHASE", id, name, bytes)).rejects.toThrow(/Only PDF, JPEG, PNG or WebP/);
    }
    await expect(add("PURCHASE", id, "empty.pdf", Buffer.alloc(0))).rejects.toThrow(/empty/);
  });

  it("cleans the name", () => {
    expect(cleanFileName("../../etc/passwd", "pdf")).toBe("passwd.pdf");
    expect(cleanFileName("C:\\Users\\x\\scan.PDF", "pdf")).toBe("scan.PDF");
    expect(cleanFileName("photo.jpeg", "jpg")).toBe("photo.jpeg");
    expect(cleanFileName("bill\u202Efdp.exe\r\n", "pdf")).toBe("billfdp.exe.pdf");
    expect(cleanFileName("...", "png")).toBe("file.png");
    expect(cleanFileName("ক".repeat(300) + ".pdf", "pdf")).toHaveLength(74);
  });

  it("holds at most 5 MB and 5 files, also when they arrive together", async () => {
    const id = await draftPurchase(), before = onDisk();
    const exact = Buffer.concat([PDF, Buffer.alloc(ATTACHMENT_MAX_BYTES - PDF.length)]);
    await expect(add("PURCHASE", id, "big.pdf", Buffer.concat([exact, Buffer.alloc(1)]))).rejects.toThrow(/larger than 5 MB/);
    expect((await upload(sa, { entity: "PURCHASE", entityId: id }, exact)).status).toBe(200);
    const many = await Promise.allSettled(Array.from({ length: 8 }, () => add("PURCHASE", id)));
    expect(many.filter((r) => r.status === "fulfilled")).toHaveLength(4);
    for (const r of many) if (r.status === "rejected") expect(String(r.reason)).toMatch(/at most 5 files/);
    expect(await prisma.attachment.count({ where: { entityId: id } })).toBe(5);
    expect(onDisk()).toBe(before + 5); // nothing is left of the refused ones
  });

  it("stops reading a body that is too large, whatever length is announced", async () => {
    const before = onDisk();
    let sent = 0;
    const endless = new ReadableStream({ pull(c) { sent += 1; c.enqueue(new Uint8Array(1024 * 1024)); if (sent > 50) c.close(); } });
    const h = { host: "localhost:3000", cookie: `dms_session=${sa.token}`, "x-csrf-token": sa.csrf, "content-type": "multipart/form-data; boundary=x" };
    const r = await POST(new NextRequest("http://localhost:3000/api/v1/attachments", { method: "POST", headers: h, body: endless, duplex: "half" } as never), ctx());
    expect([r.status, (await r.json()).error.message]).toEqual([422, "The file is larger than 5 MB"]);
    expect(sent).toBeLessThan(10);
    for (const body of ["", "no form at all"]) expect((await POST(new NextRequest("http://localhost:3000/api/v1/attachments", { method: "POST", headers: h, body }), ctx())).status).toBe(422);
    expect((await upload(sa, { entity: "PURCHASE", entityId: docs.PURCHASE }, null)).status).toBe(422);
    expect(onDisk()).toBe(before);
  });

  it("refuses unknown kinds and documents, and a request without the security token", async () => {
    expect((await upload(sa, { entity: "SALE", entityId: "x" }, PDF)).status).toBe(422);
    expect((await upload(sa, { entity: "PURCHASE", entityId: docs.EXPENSE }, PDF)).status).toBe(404);
    expect((await upload(sa, { entity: "PURCHASE", entityId: docs.PURCHASE }, PDF, "a.pdf", { "x-csrf-token": "wrong" })).status).toBe(403);
  });
});

describe("rights (OD-46): as the document", () => {
  it("each role of the application", async () => {
    const roles = Object.fromEntries(await Promise.all(["ACCOUNTANT", "MANAGER", "SALES_MANAGER", "SALES_REPRESENTATIVE", "DATA_ENTRY_OPERATOR"].map(async (r) => [r, await userWithRole(r)] as const)));
    const seen: Record<string, string> = {};
    for (const [role, who] of Object.entries(roles)) for (const entity of ATTACHMENT_ENTITIES) {
      const view = (await LIST(req(`/api/v1/attachments?entity=${entity}&entityId=${docs[entity]}`, who), ctx())).status === 200;
      const r = attachmentRights(who.auth, entity, "DRAFT");
      seen[`${role} ${entity}`] = [view && "see", r.canAdd && "add", r.canRemove && "remove"].filter(Boolean).join(" ") || "-";
      // What the page shows is what the service does.
      const id = entity === "PURCHASE" ? await draftPurchase() : entity === "VOUCHER" ? await draftVoucher() : docs[entity];
      const added = await add(entity, id, "r.pdf", PDF, who).then((x) => x.id, (e) => { if (r.canAdd && !/at most 5/.test(String(e))) throw e; return null; });
      if (!r.canAdd) expect(added, `${role} ${entity}`).toBeNull();
      const target = added ?? (await prisma.attachment.findFirst({ where: { entity } }))!.id;
      const got = await downloadAttachment(who.auth, target, meta).then(() => true, () => false);
      expect(got, `${role} ${entity}`).toBe(view);
      if (added) expect(await removeAttachment(who.auth, added, meta).then(() => true, () => false), `${role} ${entity}`).toBe(r.canRemove && (entity === "PURCHASE" || entity === "VOUCHER"));
    }
    expect(seen).toEqual({
      "ACCOUNTANT PURCHASE": "see", "ACCOUNTANT SUPPLIER_PAYMENT": "see add", "ACCOUNTANT EXPENSE": "see add", "ACCOUNTANT INCOME": "see add", "ACCOUNTANT VOUCHER": "see add remove",
      "MANAGER PURCHASE": "see add remove", "MANAGER SUPPLIER_PAYMENT": "see add", "MANAGER EXPENSE": "see", "MANAGER INCOME": "see", "MANAGER VOUCHER": "see",
      "SALES_MANAGER PURCHASE": "-", "SALES_MANAGER SUPPLIER_PAYMENT": "-", "SALES_MANAGER EXPENSE": "-", "SALES_MANAGER INCOME": "-", "SALES_MANAGER VOUCHER": "-",
      "SALES_REPRESENTATIVE PURCHASE": "-", "SALES_REPRESENTATIVE SUPPLIER_PAYMENT": "-", "SALES_REPRESENTATIVE EXPENSE": "-", "SALES_REPRESENTATIVE INCOME": "-", "SALES_REPRESENTATIVE VOUCHER": "-",
      "DATA_ENTRY_OPERATOR PURCHASE": "see add remove", "DATA_ENTRY_OPERATOR SUPPLIER_PAYMENT": "see", "DATA_ENTRY_OPERATOR EXPENSE": "-", "DATA_ENTRY_OPERATOR INCOME": "-", "DATA_ENTRY_OPERATOR VOUCHER": "-",
    });
  });

  it("a file of a document one may not see is answered like one that does not exist", async () => {
    const buyer = await userWithCustomRole("BUYER", [["purchases", "VIEW"]]);
    const secret = (await prisma.attachment.findFirstOrThrow({ where: { entity: "EXPENSE" } })).id;
    const ask = async (id: string, route = DOWNLOAD, method = "GET") => { const r = await route(req(`/api/v1/attachments/${id}`, { ...buyer, method }), ctx({ id })); return [r.status, (await r.json()).error.message]; };
    expect(await ask(secret)).toEqual(await ask("none"));
    expect(await ask(secret, DELETE, "DELETE")).toEqual(await ask("none", DELETE, "DELETE"));
    await expect(listAttachments(buyer.auth, "EXPENSE", [docs.EXPENSE])).rejects.toThrow(/permission/);
  });

  it("an SR self-service account gets nothing, even with a right to see purchases", async () => {
    const who = await userWithCustomRole("SR_PLUS", [["purchases", "VIEW"], ["purchases", "EDIT"]]);
    const rep = await createRep(sa.auth, { name: "Rep", type: "SR", mobile: "01712345678" }, meta);
    const { employeeId } = await prisma.salesRepresentative.findUniqueOrThrow({ where: { id: rep.id }, select: { employeeId: true } });
    await prisma.user.update({ where: { id: who.user.id }, data: { employeeId } });
    const id = (await prisma.attachment.findFirstOrThrow({ where: { entity: "PURCHASE" } })).id;
    expect((await LIST(req(`/api/v1/attachments?entity=PURCHASE&entityId=${docs.PURCHASE}`, who), ctx())).status).toBe(403);
    expect((await DOWNLOAD(req(`/api/v1/attachments/${id}`, who), ctx({ id }))).status).toBe(403);
    expect((await upload(who, { entity: "PURCHASE", entityId: docs.PURCHASE }, PDF)).status).toBe(403);
  });
});

describe("removing (OD-46): only while the document is a draft", () => {
  it("removes row and file from a draft and records it; after posting files can be added, not removed", async () => {
    for (const entity of ["PURCHASE", "VOUCHER"] as const) {
      const id = entity === "PURCHASE" ? await draftPurchase() : await draftVoucher();
      const wrong = await add(entity, id, "wrong.pdf"), file = await stored(wrong.id);
      await removeAttachment(sa.auth, wrong.id, meta);
      expect(existsSync(file)).toBe(false);
      expect((await prisma.auditLog.findFirstOrThrow({ where: { action: "REMOVE_ATTACHMENT", entityId: id } })).before).toMatchObject({ fileName: "wrong.pdf" });

      const kept = await add(entity, id, "kept.pdf");
      if (entity === "PURCHASE") await postPurchase(sa.auth, id, {}, meta); else await postVoucher(sa.auth, id, {}, meta);
      await add(entity, id, "later.pdf");
      await expect(removeAttachment(sa.auth, kept.id, meta)).rejects.toThrow(/keeps its files/);
      expect(existsSync(await stored(kept.id))).toBe(true);
    }
    const paid = (await prisma.attachment.findFirstOrThrow({ where: { entity: "SUPPLIER_PAYMENT" } })).id;
    await expect(removeAttachment(sa.auth, paid, meta)).rejects.toThrow(/keeps its files/);
  });

  it("deleting a draft removes its files and names them in the audit log", async () => {
    const p = await draftPurchase(), v = await draftVoucher();
    const files = [await stored((await add("PURCHASE", p, "one.pdf")).id), await stored((await add("VOUCHER", v, "two.pdf")).id)];
    await deletePurchase(sa.auth, p, meta);
    await deleteVoucher(sa.auth, v, meta);
    expect(files.map((f) => existsSync(f))).toEqual([false, false]);
    expect(await prisma.attachment.count({ where: { entityId: { in: [p, v] } } })).toBe(0);
    for (const [id, name] of [[p, "one.pdf"], [v, "two.pdf"]]) expect((await prisma.auditLog.findFirstOrThrow({ where: { action: "DELETE", entityId: id } })).before).toMatchObject({ attachments: [name] });
  });
});

describe("the database's own rules", () => {
  const row = (over: Record<string, unknown> = {}) => ({ entity: "PURCHASE", entityId: docs.PURCHASE, fileName: "x.pdf", storagePath: `attachments/${createHash("md5").update(String(Math.random())).digest("hex")}.pdf`, mimeType: "application/pdf", sizeBytes: 1, sha256: "0".repeat(64), uploadedBy: sa.auth.user.id, ...over });
  /** Undone afterwards, also when it is accepted. */
  const attempt = (fn: (tx: Parameters<Parameters<typeof withTx>[0]>[0]) => Promise<unknown>) => withTx(async (tx) => { await fn(tx); throw new Error("ACCEPTED"); });

  it("accepts a correct row (control) and refuses each wrong one", async () => {
    await expect(attempt((tx) => tx.attachment.create({ data: row() }))).rejects.toThrow("ACCEPTED");
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ entity: "SALE" }, /DMS_ATTACHMENT|attachments_entity/], [{ entityId: "none" }, /does not exist/], [{ entity: "EXPENSE" }, /does not exist/],
      [{ sizeBytes: 0 }, /attachments_size/], [{ sizeBytes: ATTACHMENT_MAX_BYTES + 1 }, /attachments_size/], [{ sha256: "x" }, /attachments_sha256/],
      [{ fileName: "" }, /attachments_file_name/], [{ fileName: "a/b.pdf" }, /attachments_file_name/], [{ fileName: "a\nb.pdf" }, /attachments_file_name/],
      [{ storagePath: "../../.env" }, /attachments_storage/], [{ storagePath: "logo/a.png" }, /attachments_storage/], [{ mimeType: "text/html" }, /attachments_storage/], [{ mimeType: "image/png" }, /attachments_storage/],
      [{ uploadedBy: "nobody" }, /foreign key|Foreign key/i],
    ];
    for (const [over, why] of bad) await expect(attempt((tx) => tx.attachment.create({ data: row(over) as never })), JSON.stringify(over)).rejects.toThrow(why);
  });

  it("nobody changes a row, removes one from a posted document, writes without the key, empties the table or deletes a draft with files", async () => {
    const posted = await prisma.attachment.findFirstOrThrow({ where: { entity: "EXPENSE" } });
    const drafted = await add("PURCHASE", docs.PURCHASE);
    await expect(attempt((tx) => tx.attachment.update({ where: { id: drafted.id }, data: { fileName: "y.pdf" } }))).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(attempt((tx) => tx.attachment.delete({ where: { id: posted.id } }))).rejects.toThrow(/only while its document is a draft/);
    await expect(attempt((tx) => tx.attachment.delete({ where: { id: drafted.id } }))).rejects.toThrow("ACCEPTED");
    await expect(prisma.attachment.create({ data: row() as never })).rejects.toThrow(/DMS_ATTACHMENT_INTEGRITY/);
    await expect(prisma.attachment.delete({ where: { id: drafted.id } })).rejects.toThrow(/DMS_ATTACHMENT_INTEGRITY/);
    await expect(attempt((tx) => tx.purchase.delete({ where: { id: docs.PURCHASE } }))).rejects.toThrow(/files still belong/);
    // The owner's role meets the same rules.
    await expect(ownerDb.$executeRawUnsafe(`TRUNCATE "attachments"`)).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(ownerDb.$transaction(async (tx) => { await attestTx(tx as never); await tx.$executeRaw`DELETE FROM "attachments" WHERE "id" = ${posted.id}`; })).rejects.toThrow(/only while its document is a draft/);
  });

  it("posting and removing at the same time: the document never loses a file after it was posted", async () => {
    for (let i = 0; i < 4; i += 1) {
      const id = await draftVoucher(), a = await add("VOUCHER", id);
      const [post, remove] = await Promise.allSettled([postVoucher(sa.auth, id, {}, meta), removeAttachment(sa.auth, a.id, meta)]);
      expect(post.status).toBe("fulfilled");
      const v = await prisma.voucher.findUniqueOrThrow({ where: { id } });
      const removed = await prisma.auditLog.findFirst({ where: { action: "REMOVE_ATTACHMENT", entityId: id } });
      expect(await prisma.attachment.count({ where: { entityId: id } })).toBe(remove.status === "fulfilled" ? 0 : 1);
      if (remove.status === "fulfilled") expect(removed!.createdAt.getTime()).toBeLessThanOrEqual(v.postedAt!.getTime() + 1000);
      else expect(String(remove.reason)).toMatch(/draft|keeps its files/);
    }
  });

  it("the migration stops, and changes nothing, when the unused table holds rows", async () => {
    await expect(ownerDb.$transaction(async (tx) => { await tx.$executeRawUnsafe(readFileSync(MIGRATION, "utf8").split("\n\nALTER TABLE")[0]); })).rejects.toThrow(/DMS_ATTACHMENTS_NOT_EMPTY/);
  });
});

it("db:verify and the download notice a changed and a missing file", async () => {
  const changed = await add("INCOME", docs.INCOME), missing = await add("INCOME", docs.INCOME);
  writeFileSync(await stored(changed.id), Buffer.concat([PDF, Buffer.from(" ")]));
  rmSync(await stored(missing.id));
  expect((await fileCheck()).problems).toEqual([
    `attachment ${changed.id} (INCOME ${docs.INCOME}): its file is changed; restore it from a backup`,
    `attachment ${missing.id} (INCOME ${docs.INCOME}): its file is missing; restore it from a backup`,
  ]);
  for (const x of [changed, missing]) await expect(downloadAttachment(sa.auth, x.id, meta)).rejects.toThrow(/missing or was changed/);
  expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toHaveLength(1);
});
