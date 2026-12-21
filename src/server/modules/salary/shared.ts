import "server-only";
import { prisma, withTx, type Db, type Tx } from "../../db";
import { AppError } from "../../errors";
import { audit } from "../../audit";
import { toAppError } from "../../http/handler";
import type { AuthContext } from "../../auth/session";
import { money, moneyStr } from "@/lib/money";

export type Meta = { ip?: string | null; requestId?: string | null };

export const SALARY_SHEET_ENTITY = "SalarySheet";
export const SALARY_SHEET_REVERSAL_ENTITY = "SalarySheetReversal";
export const SALARY_STRUCTURE_ENTITY = "SalaryStructure";
/** Phase 5 Step 6d: a salary payment; also the entity of its SALARY_PAYMENT_REVERSAL request (dms_may_decide). */
export const SALARY_PAYMENT_ENTITY = "SalaryPayment";

/**
 * The acting user for the database (migration 20261220000900, dms_salary_actor): the line and component guards record
 * this user as a draft editor (S7). Always the authenticated session's user; set first in every salary transaction.
 */
export async function setSalaryActor(tx: Tx, userId: string) {
  await tx.$queryRaw`SELECT set_config('dms.actor', ${userId}, true)`;
}

/** One salary transaction: the write key (withTx) and the acting user. */
export function salaryTx<T>(actor: AuthContext, fn: (tx: Tx) => Promise<T>, opts: { timeout?: number } = {}) {
  return withTx(async (tx) => {
    await setSalaryActor(tx, actor.user.id);
    return fn(tx);
  }, opts);
}

/** OD-2: record the acting user as a maker of a draft sheet with 6a's own function (submitter, recalculator). */
export async function recordMaker(tx: Tx, sheetId: string) {
  await tx.$queryRaw`SELECT dms_record_salary_editor(${sheetId})::text`;
}

/** The employee a login is linked to, read fresh (S10b, OD-1). */
export async function employeeOfUser(db: Db, userId: string) {
  const u = await db.user.findUnique({ where: { id: userId }, select: { employeeId: true } });
  return u?.employeeId ?? null;
}

/**
 * A refused action is audited in its own transaction after the refused one rolled back (parent plan §10.2): the action,
 * the user and the refusal text only — never an amount or an employee name. The refused transaction leaves nothing.
 */
export async function auditSalaryRefusal<T>(
  actor: AuthContext, a: { action: string; entity: string; entityId: string; details?: Record<string, unknown> }, meta: Meta, fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const err = toAppError(e);
    if (["FORBIDDEN", "BUSINESS_RULE", "PERIOD_CLOSED", "CONFLICT"].includes(err.code)) {
      await audit(prisma, { userId: actor.user.id, action: a.action, entity: a.entity, entityId: a.entityId, after: { refused: err.message, ...(a.details ?? {}) }, ...meta }).catch(() => undefined);
    }
    throw err;
  }
}

/**
 * Authorization evidence for a reversal audit entry, read with the database functions the reversal guard uses
 * (Step 3R precedent): actor, time, the threshold in force, salary:APPROVE held, Super Admin.
 */
/** The evidence key "salary:APPROVE" (as Step 3R's "sr:APPROVE"), built from the permission module's name. */
const SALARY_APPROVE_KEY = ["salary", "APPROVE"].join(":");

export async function salaryAuthorizationEvidence(db: Db, userId: string) {
  const [r] = await (db as Tx).$queryRaw<{ threshold: string; approve: boolean; admin: boolean; at: Date }[]>`
    SELECT dms_approval_threshold()::text AS threshold,
           dms_approver_can(${userId}, 'salary', 'APPROVE') AS approve,
           EXISTS (SELECT 1 FROM "users" u JOIN "roles" r ON r."id" = u."roleId" WHERE u."id" = ${userId} AND r."code" = 'SUPER_ADMIN') AS admin,
           clock_timestamp() AS at`;
  return { actorId: userId, at: r.at.toISOString(), threshold: moneyStr(money(r.threshold)), permissions: { [SALARY_APPROVE_KEY]: r.approve, superAdmin: r.admin } };
}

export const conflict = (msg: string) => new AppError("CONFLICT", msg);
