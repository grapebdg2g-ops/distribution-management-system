import "server-only";
import { prisma, withTx, Prisma, type Db, type Tx } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { can, type AuthContext } from "../../auth/session";
import { notifyPermitted } from "../notifications/service";
import type { ApprovalType } from "@/generated/prisma/enums";
import type { ListQuery } from "../../http/handler";

type Meta = { ip?: string | null; requestId?: string | null };

export const APPROVAL_LABELS: Record<ApprovalType, string> = {
  BACKDATED_STOCK: "Back-dated stock entry",
  STOCK_ADJUSTMENT: "Stock adjustment",
  CREDIT_LIMIT_OVERRIDE: "Credit limit override",
  NEGATIVE_STOCK: "Negative stock",
  REVERSAL: "Reversal",
  JOURNAL_VOUCHER: "Journal voucher",
  PRICE_BELOW_COST: "Price below cost",
  OPENING_BALANCE_IMPORT: "Opening balance import",
  PERIOD_UNLOCK: "Unlock period",
  YEAR_END_CLOSE: "Year-end close",
  COMMISSION_STATEMENT: "Commission statement",
  SR_SHORTAGE_WRITE_OFF: "SR/DSR shortage write-off",
  COMMISSION_OFFSET: "Commission offset",
  SR_DEPOSIT_REVERSAL: "SR/DSR deposit reversal",
  FIELD_COLLECTION_REVERSAL: "Field collection reversal",
  SALARY_SHEET: "Salary sheet",
  SR_WRITE_OFF_REVERSAL: "SR/DSR shortage write-off reversal",
  COMMISSION_OFFSET_REVERSAL: "Commission offset reversal",
  SALARY_SHEET_REVERSAL: "Salary sheet reversal",
  SALARY_PAYMENT_REVERSAL: "Salary payment reversal",
  COMMISSION_PAYMENT_REVERSAL: "Commission payment reversal",
};

/**
 * Phase 5 approvals decided by a user holding BOTH sr:APPROVE and accounting:APPROVE (owner decisions B3, C3, E1).
 * O1: the only other rule is maker ≠ checker; the original poster of a deposit or collection may approve another
 * user's above-threshold reversal request.
 */
export const SR_ACCOUNTING_APPROVALS: readonly ApprovalType[] = [
  "COMMISSION_STATEMENT", "SR_SHORTAGE_WRITE_OFF", "COMMISSION_OFFSET", "SR_DEPOSIT_REVERSAL", "FIELD_COLLECTION_REVERSAL",
  "SR_WRITE_OFF_REVERSAL", "COMMISSION_OFFSET_REVERSAL", // R1: mirrored by dms_may_decide() in migration 20261220000500
  "COMMISSION_PAYMENT_REVERSAL", // Step 10a; its recorder never decides (OD-38, commissionPaymentReversalBlockers)
];

/**
 * Owner decision D13: unlocking a period and closing a year are asked and approved only by users of the
 * system Admin or Super Admin roles (a custom role never qualifies: role codes are fixed and those two
 * codes belong only to the system roles, enforced by the database).
 */
export function isSystemAdmin(auth: AuthContext) {
  return auth.user.roleCode === "ADMIN" || auth.user.roleCode === "SUPER_ADMIN";
}

export const ACCOUNTING_APPROVAL_ENTITIES = ["Voucher", "Expense", "Income", "JournalEntry", "FinancialYear"];
const ACCOUNTING_ENTITIES = new Set(ACCOUNTING_APPROVAL_ENTITIES);

/** Phase 5 Step 3: SR/DSR cash documents decided on the SR & DSR approvals screen. */
export const SR_APPROVAL_ENTITIES = ["FieldCollection", "SrDeposit", "SrWriteOff", "CommissionOffset", "CommissionStatement", "CommissionPayment"];
const SR_ENTITIES = new Set(SR_APPROVAL_ENTITIES);

/**
 * Phase 5 Step 6c (docs/PHASE5_STEP6C_PLAN.md §7; parent plan §7.4): salary requests are private. They are listed only
 * on the salary approvals screen (salary:VIEW), never in the general approvals lists, and their notifications go only
 * to users who may decide them (salary:APPROVE + approvals:APPROVE). Reasons and payloads carry no amounts or names.
 */
export const SALARY_APPROVAL_ENTITIES = ["SalarySheet", "SalarySheetReversal", "SalaryPayment"];
const SALARY_ENTITIES = new Set(SALARY_APPROVAL_ENTITIES);
export const SALARY_APPROVAL_TYPES: readonly ApprovalType[] = ["SALARY_SHEET", "SALARY_SHEET_REVERSAL", "SALARY_PAYMENT_REVERSAL"];

/** The approvals screen that lists requests for this kind of document. */
export function approvalsInbox(entity: string) {
  if (SALARY_ENTITIES.has(entity)) return "/salary/approvals";
  if (entity === "Sale") return "/sales/approvals";
  if (ACCOUNTING_ENTITIES.has(entity)) return "/accounting/approvals";
  if (SR_ENTITIES.has(entity)) return "/sr/approvals";
  return "/stock/approvals";
}

/** Where the approver can open the document. */
export function approvalLink(entity: string, entityId: string) {
  switch (entity) {
    case "Purchase": return `/purchases/${entityId}`;
    case "PurchaseReturn": return `/purchases/returns/${entityId}`;
    case "StockAdjustment": return `/stock/adjustments/${entityId}`;
    case "ImportJob": return `/products/import/${entityId}`;
    case "Sale": return `/sales/${entityId}`;
    case "Voucher": return `/accounting/vouchers/${entityId}`;
    case "Expense": return `/accounting/expenses/${entityId}`;
    case "Income": return `/accounting/income/${entityId}`;
    case "JournalEntry": return `/accounting/opening-balances`;
    case "FinancialYear": return `/settings/financial-years`;
    case "FieldCollection": return `/sr/field-collections/${entityId}`;
    case "SrDeposit": return `/sr/deposits/${entityId}`;
    case "SrWriteOff": return `/sr/write-offs`;
    case "CommissionStatement": return `/sr/commission/${entityId}`;
    case "CommissionOffset": return `/sr/offsets`;
    case "CommissionPayment": return `/sr/commission/payments`;
    case "SalarySheet": return `/salary/${entityId}`;
    case "SalarySheetReversal": return `/salary/${entityId}`;
    case "SalaryPayment": return `/salary/payments/${entityId}`;
    default: return "/stock/approvals";
  }
}

/**
 * Who may decide a request of this type. BACKDATED_STOCK requests are no longer created (back-dated
 * stock is refused outright since 15-12-2026); old ones still need an Admin-level approver.
 * Opening imports (stock, customer, supplier, cash & bank balances) need accounting approval rights.
 */
export function canDecide(auth: AuthContext, type: ApprovalType) {
  if (!can(auth, "approvals", "APPROVE")) return false;
  if (type === "BACKDATED_STOCK") return can(auth, "settings", "APPROVE");
  if (type === "OPENING_BALANCE_IMPORT") return can(auth, "accounting", "APPROVE");
  // Phase 4: journal vouchers and reversals need accounting approval rights (D1, D7); unlock and
  // year-end close also need a system Admin / Super Admin role (D13).
  if (type === "JOURNAL_VOUCHER" || type === "REVERSAL") return can(auth, "accounting", "APPROVE");
  if (type === "PERIOD_UNLOCK" || type === "YEAR_END_CLOSE") return isSystemAdmin(auth) && can(auth, "accounting", "APPROVE");
  // Below-cost and credit-override requests also need sales:APPROVE (PHASE3_PLAN §1.7).
  if (type === "PRICE_BELOW_COST" || type === "CREDIT_LIMIT_OVERRIDE") return can(auth, "sales", "APPROVE");
  // Phase 5 (B2, B3, C3, E1): mirrored by dms_may_decide() in migration 20261220000100.
  if (SR_ACCOUNTING_APPROVALS.includes(type)) return can(auth, "sr", "APPROVE") && can(auth, "accounting", "APPROVE");
  // Phase 5 Step 6 (docs/PHASE5_STEP6_PLAN.md §4.5.1): type level, mirrored by dms_may_decide() in migration
  // 20261220000900. The payment-reversal record rules (P5, Q1, Q3) are enforced by the database from 6a and by the
  // application's record-level check in 6d, before any such request can exist.
  if (type === "SALARY_SHEET" || type === "SALARY_SHEET_REVERSAL" || type === "SALARY_PAYMENT_REVERSAL") return can(auth, "salary", "APPROVE");
  return true;
}

/**
 * Phase 5 Step 6d (docs/PHASE5_STEP6D_PLAN.md §5.4; parent plan §4.5.1): the record-level rule for deciding a
 * SALARY_PAYMENT_REVERSAL request, mirroring dms_may_decide (migration 20261220000900): the request is for a salary
 * payment, and the decider is neither the user who recorded it (P5, Q1) nor linked to the paid employee (Q3).
 * Returns why this user may not decide (empty = may decide, given canDecide). No other approval type uses it.
 */
export async function paymentReversalBlockers(db: Db, userId: string, req: { entity: string; entityId: string }) {
  if (req.entity !== "SalaryPayment") return [{ code: "NOT_A_PAYMENT", message: "This request is not for a salary payment" }];
  const [p, u] = await Promise.all([
    db.salaryPayment.findUnique({ where: { id: req.entityId }, select: { createdById: true, employeeId: true } }),
    db.user.findUnique({ where: { id: userId }, select: { employeeId: true } }),
  ]);
  if (!p) return [{ code: "NOT_A_PAYMENT", message: "Salary payment not found" }];
  const out: { code: string; message: string }[] = [];
  if (p.createdById === userId) out.push({ code: "RECORDER", message: "You recorded this salary payment, so another user must decide its reversal (P5)" });
  if (u?.employeeId && u.employeeId === p.employeeId) out.push({ code: "OWN_PAYMENT", message: "This payment is your own salary, so another user must decide its reversal (Q3)" });
  return out;
}

/**
 * Phase 5 Step 10a (OD-38): the record-level rule for deciding a COMMISSION_PAYMENT_REVERSAL request, mirroring
 * dms_may_decide (migration 20261222000600): the request is for a commission payment that the decider did not record.
 * Returns why this user may not decide (empty = may decide, given canDecide).
 */
export async function commissionPaymentReversalBlockers(db: Db, userId: string, req: { entity: string; entityId: string }) {
  const p = req.entity === "CommissionPayment" ? await db.commissionPayment.findUnique({ where: { id: req.entityId }, select: { createdById: true } }) : null;
  if (!p) return [{ code: "NOT_A_PAYMENT", message: "This request is not for a commission payment" }];
  return p.createdById === userId ? [{ code: "RECORDER", message: "You recorded this commission payment, so another user must decide its reversal (OD-38)" }] : [];
}

/** canDecide plus the record-level rule above, for a SALARY_PAYMENT_REVERSAL request. */
export async function mayDecideSalaryPaymentReversal(db: Db, auth: AuthContext, req: { type: ApprovalType; entity: string; entityId: string }) {
  return req.type === "SALARY_PAYMENT_REVERSAL" && canDecide(auth, req.type) && (await paymentReversalBlockers(db, auth.user.id, req)).length === 0;
}

/**
 * Ask for approval (idempotent: an existing PENDING request for the same document is returned).
 * Runs in its own write so it survives the refusal of the action that needed it.
 */
export async function requestApproval(
  actor: AuthContext,
  req: { type: ApprovalType; entity: string; entityId: string; reason: string; payload?: Prisma.InputJsonValue },
  meta: Meta,
) {
  const pending = () => prisma.approvalRequest.findFirst({ where: { type: req.type, entity: req.entity, entityId: req.entityId, status: "PENDING" } });
  const existing = await pending();
  if (existing) return existing;
  try {
    return await withTx((tx) => requestApprovalIn(tx, actor, req, meta));
  } catch (e) {
    // Two requests at the same moment: the unique index approval_one_pending lets one through; the
    // other gets that same pending request back.
    if ((e as { code?: string }).code === "P2002") {
      const winner = await pending();
      if (winner) return winner;
    }
    throw e;
  }
}

/** Create the request inside the caller's transaction (the document's status changes with it). */
export async function requestApprovalIn(
  tx: Tx, actor: AuthContext,
  req: { type: ApprovalType; entity: string; entityId: string; reason: string; payload?: Prisma.InputJsonValue },
  meta: Meta,
) {
  {
    const created = await tx.approvalRequest.create({
      data: { type: req.type, entity: req.entity, entityId: req.entityId, reason: req.reason, payload: req.payload ?? Prisma.JsonNull, requestedById: actor.user.id },
    });
    await audit(tx, { userId: actor.user.id, action: "REQUEST_APPROVAL", entity: req.entity, entityId: req.entityId, after: { type: req.type, reason: req.reason }, ...meta });
    const n = { type: "APPROVAL_PENDING", title: `${APPROVAL_LABELS[req.type]} needs approval`, body: req.reason, link: approvalsInbox(req.entity) };
    if (SALARY_APPROVAL_TYPES.includes(req.type) || SALARY_ENTITIES.has(req.entity)) await notifySalaryApprovers(tx, n, req.type === "SALARY_PAYMENT_REVERSAL" ? await paymentReversalExcluded(tx, actor.user.id, req) : []);
    else await notifyPermitted(tx, "approvals", "APPROVE", n);
    return created;
  }
}

/**
 * The APPROVED request for this document, if any. It stays APPROVED for the audit trail; it cannot be
 * reused because a document posts only once (DRAFT → POSTED, and a reversed document never posts again).
 */
export async function approvedRequest(db: Db, type: ApprovalType, entity: string, entityId: string) {
  return db.approvalRequest.findFirst({ where: { type, entity, entityId, status: "APPROVED" }, orderBy: { decidedAt: "desc" } });
}

/**
 * Who must not be told about a payment reversal request (Step 6d §5.3): they may not decide it — the requester, the
 * payment's recorder (P5) and every login linked to the paid employee (Q3).
 */
async function paymentReversalExcluded(db: Db, requesterId: string, req: { entity: string; entityId: string }) {
  const p = req.entity === "SalaryPayment" ? await db.salaryPayment.findUnique({ where: { id: req.entityId }, select: { createdById: true, employeeId: true } }) : null;
  const payees = p ? await db.user.findMany({ where: { employeeId: p.employeeId }, select: { id: true } }) : [];
  return [requesterId, ...(p ? [p.createdById] : []), ...payees.map((u) => u.id)];
}

/** Salary requests go only to active users who may decide them: salary:APPROVE and approvals:APPROVE (or Super Admin). */
async function notifySalaryApprovers(db: Db, n: { type: string; title: string; body?: string; link?: string }, exclude: string[] = []) {
  const has = (module: string, action: "APPROVE"): Prisma.UserWhereInput => ({ role: { permissions: { some: { permission: { module, action } } } } });
  const users = await db.user.findMany({
    where: {
      status: "ACTIVE", OR: [{ role: { code: "SUPER_ADMIN" } }, { AND: [has("salary", "APPROVE"), has("approvals", "APPROVE")] }],
      ...(exclude.length ? { id: { notIn: exclude } } : {}),
    },
    select: { id: true },
  });
  if (!users.length) return;
  await db.notification.createMany({ data: users.map((u) => ({ userId: u.id, type: n.type, title: n.title, body: n.body ?? null, link: n.link ?? null })) });
}

/**
 * Requests for an approvals screen. Without an entity filter (the general lists) salary requests are left out; the
 * salary approvals screen asks for them by entity (§7.4).
 */
export async function listApprovals(q: ListQuery & { status?: string; type?: string; entity?: string; entities?: string[] }) {
  const where: Prisma.ApprovalRequestWhereInput = {
    ...(q.entity ? { entity: q.entity } : q.entities ? { entity: { in: q.entities } } : { entity: { notIn: SALARY_APPROVAL_ENTITIES } }),
    ...(q.status ? { status: q.status as never } : {}),
    ...(q.type ? { type: q.type as never } : {}),
    ...(q.search ? { reason: { contains: q.search, mode: "insensitive" as const } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.approvalRequest.findMany({
      where,
      include: { requestedBy: { select: { fullName: true } }, decidedBy: { select: { fullName: true } } },
      orderBy: [{ status: "asc" }, { createdAt: "desc" }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
    prisma.approvalRequest.count({ where }),
  ]);
  return { rows, total };
}

export async function decideApproval(actor: AuthContext, id: string, decision: "APPROVED" | "REJECTED", note: string | undefined, meta: Meta) {
  return withTx((tx) => decideApprovalIn(tx, actor, id, decision, note, meta));
}

/**
 * Record a decision inside the caller's transaction, so a document that posts on approval (Phase 4
 * journal vouchers, reversals, unlock, year-end close) posts in the same transaction as the decision.
 */
export async function decideApprovalIn(tx: Tx, actor: AuthContext, id: string, decision: "APPROVED" | "REJECTED", note: string | undefined, meta: Meta) {
  {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "approval_requests" WHERE "id" = ${id} FOR UPDATE`;
    if (!rows.length) throw notFound("Approval request");
    const r = await tx.approvalRequest.findUniqueOrThrow({ where: { id } });
    if (r.status !== "PENDING") throw rule(`This request is already ${r.status.toLowerCase()}`);
    if (r.requestedById === actor.user.id) throw forbidden("You cannot approve or reject your own request");
    if (!canDecide(actor, r.type)) throw forbidden(r.type === "BACKDATED_STOCK" ? "Back-dated stock entries need an Admin to approve them" : undefined);
    if (r.type === "SALARY_PAYMENT_REVERSAL") {
      const [b] = await paymentReversalBlockers(tx, actor.user.id, r);
      if (b) throw new AppError("FORBIDDEN", b.message, { code: b.code });
    }
    if (r.type === "COMMISSION_PAYMENT_REVERSAL") {
      const [b] = await commissionPaymentReversalBlockers(tx, actor.user.id, r);
      if (b) throw new AppError("FORBIDDEN", b.message, { code: b.code });
    }
    if (decision === "REJECTED" && !note?.trim()) throw new AppError("VALIDATION_ERROR", "Give a reason for the rejection", { fieldErrors: { note: ["Required when rejecting"] } });
    const updated = await tx.approvalRequest.update({
      where: { id },
      data: { status: decision, decidedById: actor.user.id, decidedAt: new Date(), decisionNote: note?.trim() || null },
    });
    await audit(tx, { userId: actor.user.id, action: decision === "APPROVED" ? "APPROVE" : "REJECT", entity: r.entity, entityId: r.entityId, before: { status: r.status }, after: { status: decision, type: r.type, note }, ...meta });
    await tx.notification.create({
      data: {
        userId: r.requestedById, type: "APPROVAL_DECIDED",
        title: `${APPROVAL_LABELS[r.type]} ${decision === "APPROVED" ? "approved" : "rejected"}`,
        body: note?.trim() || r.reason, link: approvalLink(r.entity, r.entityId),
      },
    });
    return updated;
  }
}
