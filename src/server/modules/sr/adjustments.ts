import "server-only";
import { prisma, withTx, type Tx } from "../../db";
import { AppError, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { nextDocNumber } from "../../posting/numbering";
import { postJournal } from "../../posting/journal";
import { assertNotFuture } from "../purchases/service";
import { decideApprovalIn, requestApprovalIn } from "../approvals/service";
import type { RepScope } from "./scope";
import { lockRep, repBalance } from "./ledger";
import { srAdjustmentSchema } from "@/lib/validation/field-cash";
import { dec, formatBDT, money, moneyStr, type Dec } from "@/lib/money";
import { dbDateToISO, isoToDbDate } from "@/lib/dates";
import type { SrDocStatus } from "@/generated/prisma/enums";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * SR/DSR cash-shortage write-offs and commission offsets (docs/PHASE5_PLAN.md M2; P5-Q7, B3, B7).
 *
 *  - A shortage stays on the rep's SR Receivable until it is deposited, offset or written off.
 *  - Write-off: Dr 6860 SR/DSR Cash Shortage Write-off / Cr 1250 SR/DSR Receivable (rep).
 *  - Offset:    Dr 2300 Commission Payable (rep) / Cr 1250 SR/DSR Receivable (rep), never above either balance.
 *  - Requested by an sr:POST user as PENDING with an approval request; another user holding sr:APPROVE and
 *    accounting:APPROVE approves (it posts in the same transaction, on its own date) or rejects it. Never edited or
 *    deleted. The database enforces the same (migration 20261220000300).
 */

export type AdjustmentKind = "writeOff" | "offset";

const CONF = {
  writeOff: { entity: "SrWriteOff", type: "SR_SHORTAGE_WRITE_OFF", docType: "SR_WRITE_OFF", source: "SR_WRITE_OFF", label: "Shortage write-off" },
  offset: { entity: "CommissionOffset", type: "COMMISSION_OFFSET", docType: "COMMISSION_OFFSET", source: "COMMISSION_OFFSET", label: "Commission offset" },
} as const;

export const ADJUSTMENT_ENTITIES: Record<string, AdjustmentKind> = { SrWriteOff: "writeOff", CommissionOffset: "offset" };

type Doc = { id: string; no: string; date: Date; repId: string; amount: { toString(): string }; reason: string; status: string; createdById: string };

async function loadDoc(db: Tx | typeof prisma, kind: AdjustmentKind, id: string, lock: boolean): Promise<Doc | null> {
  if (lock) {
    const rows = kind === "writeOff"
      ? await (db as Tx).$queryRaw<{ id: string }[]>`SELECT "id" FROM "sr_write_offs" WHERE "id" = ${id} FOR UPDATE`
      : await (db as Tx).$queryRaw<{ id: string }[]>`SELECT "id" FROM "commission_offsets" WHERE "id" = ${id} FOR UPDATE`;
    if (!rows.length) return null;
  }
  if (kind === "writeOff") {
    const d = await db.srWriteOff.findUnique({ where: { id } });
    return d && { ...d, no: d.writeOffNo };
  }
  const d = await db.commissionOffset.findUnique({ where: { id } });
  return d && { ...d, no: d.offsetNo };
}

/** What the rep can have settled: the SR Receivable (and, for an offset, the commission payable too). */
async function limits(tx: Tx, kind: AdjustmentKind, repId: string, amount: Dec) {
  const held = await repBalance(tx, repId, "SR_RECEIVABLE");
  if (amount.gt(held)) throw new AppError("VALIDATION_ERROR", `The SR / DSR holds ${formatBDT(moneyStr(held))} on SR / DSR Receivable; the amount cannot be more`, { fieldErrors: { amount: [`At most ${formatBDT(moneyStr(held))}`] } });
  if (kind === "offset") {
    const owed = await repBalance(tx, repId, "COMMISSION_PAYABLE");
    if (amount.gt(owed)) throw new AppError("VALIDATION_ERROR", `The SR / DSR's commission payable is ${formatBDT(moneyStr(owed))}; the offset cannot be more`, { fieldErrors: { amount: [`At most ${formatBDT(moneyStr(owed))}`] } });
  }
}

export async function requestAdjustment(actor: AuthContext, kind: AdjustmentKind, raw: unknown, meta: Meta) {
  const v = parseInput(srAdjustmentSchema, raw);
  assertNotFuture(v.date);
  const c = CONF[kind];
  const amount = money(dec(v.amount));
  return withTx(async (tx) => {
    await lockRep(tx, v.repId);
    const rep = await tx.salesRepresentative.findUniqueOrThrow({ where: { id: v.repId }, include: { employee: { select: { name: true } } } });
    await limits(tx, kind, v.repId, amount);
    const no = await nextDocNumber(tx, c.docType, v.date);
    const data = { date: isoToDbDate(v.date), repId: v.repId, amount: moneyStr(amount), reason: v.reason, createdById: actor.user.id };
    const doc = kind === "writeOff" ? await tx.srWriteOff.create({ data: { ...data, writeOffNo: no } }) : await tx.commissionOffset.create({ data: { ...data, offsetNo: no } });
    const req = await requestApprovalIn(tx, actor, {
      type: c.type, entity: c.entity, entityId: doc.id,
      reason: `${c.label} ${no} for ${rep.employee.name} (${rep.code}), ${formatBDT(moneyStr(amount))}: ${v.reason}`,
      payload: { docNo: no, amount: moneyStr(amount), repId: v.repId },
    }, meta);
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: c.entity, entityId: doc.id, after: { no, repId: v.repId, date: v.date, amount: moneyStr(amount), reason: v.reason, approvalId: req.id }, ...meta });
    return { id: doc.id, no, status: "PENDING" as const, approvalId: req.id };
  });
}

/** Approvals inbox: approve (posts the journal in the same transaction) or reject a write-off / offset. */
export async function decideAdjustment(actor: AuthContext, approvalId: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  return withTx(async (tx) => {
    const updated = await decideApprovalIn(tx, actor, approvalId, decision, note ?? undefined, meta);
    const kind = ADJUSTMENT_ENTITIES[updated.entity];
    if (!kind) throw new AppError("INTERNAL", "Not a write-off or commission offset request");
    const c = CONF[kind];
    const d = await loadDoc(tx, kind, updated.entityId, true);
    if (!d) throw notFound(c.label);
    if (d.status !== "PENDING") throw rule(`${d.no} is already ${d.status.toLowerCase()}`);
    const decided = { approvalId: updated.id, decidedById: actor.user.id, decidedAt: new Date() };
    if (decision === "REJECTED") {
      if (kind === "writeOff") await tx.srWriteOff.update({ where: { id: d.id }, data: { status: "REJECTED", ...decided } });
      else await tx.commissionOffset.update({ where: { id: d.id }, data: { status: "REJECTED", ...decided } });
      await audit(tx, { userId: actor.user.id, action: "REJECT", entity: c.entity, entityId: d.id, after: { no: d.no, note }, ...meta });
      return updated;
    }
    const amount = dec(d.amount.toString());
    await lockRep(tx, d.repId);
    await limits(tx, kind, d.repId, amount);
    const rep = await tx.salesRepresentative.findUniqueOrThrow({ where: { id: d.repId }, include: { employee: { select: { name: true } } } });
    const je = await postJournal(tx, {
      date: dbDateToISO(d.date), source: c.source, sourceId: d.id, userId: actor.user.id, approvalRequestId: updated.id,
      narration: `${c.label} ${d.no}: ${rep.employee.name} (${rep.code}): ${d.reason}`,
      lines: [
        kind === "writeOff" ? { account: { key: "SR_SHORTAGE_WRITE_OFF" }, debit: amount } : { account: { key: "COMMISSION_PAYABLE" }, debit: amount, salesRepId: d.repId },
        { account: { key: "SR_RECEIVABLE" }, credit: amount, salesRepId: d.repId },
      ],
    });
    if (kind === "writeOff") await tx.srWriteOff.update({ where: { id: d.id }, data: { status: "POSTED", ...decided, journalEntryId: je.id } });
    else await tx.commissionOffset.update({ where: { id: d.id }, data: { status: "POSTED", ...decided, journalEntryId: je.id } });
    await audit(tx, { userId: actor.user.id, action: "POST", entity: c.entity, entityId: d.id, after: { no: d.no, entryNo: je.entryNo, amount: moneyStr(amount), approvalId: updated.id, requestedById: d.createdById }, ...meta });
    return updated;
  });
}

export type AdjustmentListQuery = ListQuery & { status?: string; repId?: string };

export async function listAdjustments(kind: AdjustmentKind, q: AdjustmentListQuery, scope: RepScope = null) {
  const status = q.status === "PENDING" || q.status === "POSTED" || q.status === "REJECTED" ? (q.status as SrDocStatus) : undefined;
  const where = {
    AND: [scope ? { repId: scope.repId } : {}, {
      ...(status ? { status } : {}),
      ...(q.repId ? { repId: q.repId } : {}),
    }],
  };
  const include = { rep: { select: { id: true, code: true, type: true, employee: { select: { name: true } } } }, journalEntry: { select: { entryNo: true } } } as const;
  const args = { where, include, orderBy: [{ date: "desc" as const }, { createdAt: "desc" as const }], skip: (q.page - 1) * q.pageSize, take: q.pageSize };
  const [rows, total] = kind === "writeOff"
    ? await Promise.all([prisma.srWriteOff.findMany(args).then((r) => r.map((x) => ({ ...x, no: x.writeOffNo }))), prisma.srWriteOff.count({ where })])
    : await Promise.all([prisma.commissionOffset.findMany(args).then((r) => r.map((x) => ({ ...x, no: x.offsetNo }))), prisma.commissionOffset.count({ where })]);
  const ids = [...new Set(rows.flatMap((r) => [r.createdById, r.decidedById]).filter((x): x is string => !!x))];
  const users = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  const pending = await prisma.approvalRequest.findMany({ where: { entity: CONF[kind].entity, entityId: { in: rows.map((r) => r.id) }, status: "PENDING" }, select: { id: true, entityId: true } });
  const pendingOf = new Map(pending.map((p) => [p.entityId, p.id]));
  return {
    rows: rows.map((r) => ({ ...r, createdByName: users.get(r.createdById) ?? "", decidedByName: r.decidedById ? users.get(r.decidedById) ?? "" : null, pendingApprovalId: pendingOf.get(r.id) ?? null })),
    total,
  };
}
