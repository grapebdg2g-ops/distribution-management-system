import "server-only";
import { prisma, withTx, type Db } from "../../db";
import { AppError, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import { assignmentSchema } from "@/lib/validation/customers";
import { assertCustomerInScope, type RepScope } from "./scope";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * Customer assignment (P5-Q4, B5): exactly one active rep (an active SR or DSR) per customer, enforced by a
 * unique database rule. A change ends the current assignment (when, who, reason) and starts the new one; the
 * history is never deleted. Needs sr:EDIT and a reason. The Walk-in Customer is never assigned.
 */
export async function activeRepId(db: Db, customerId: string): Promise<string | null> {
  const a = await db.customerRepAssignment.findFirst({ where: { customerId, endedAt: null }, select: { repId: true } });
  return a?.repId ?? null;
}

const repName = { select: { id: true, code: true, type: true, status: true, employee: { select: { name: true } } } } as const;
const userName = { select: { fullName: true } } as const;

export async function assignmentHistory(customerId: string, scope: RepScope = null) {
  await assertCustomerInScope(prisma, scope, customerId);
  const rows = await prisma.customerRepAssignment.findMany({
    where: { customerId }, orderBy: { startedAt: "desc" },
    include: { rep: repName, startedBy: userName, endedBy: userName },
  });
  return rows.map((r) => ({
    id: r.id, rep: { id: r.rep.id, code: r.rep.code, type: r.rep.type, name: r.rep.employee.name },
    startedAt: r.startedAt, startedBy: r.startedBy.fullName, startReason: r.startReason,
    endedAt: r.endedAt, endedBy: r.endedBy?.fullName ?? null, endReason: r.endReason,
  }));
}

/** Customers currently assigned to a rep. */
export async function repCustomers(repId: string) {
  const rows = await prisma.customerRepAssignment.findMany({
    where: { repId, endedAt: null }, orderBy: { customer: { name: "asc" } },
    include: { customer: { select: { id: true, code: true, name: true, mobile: true, area: true, status: true } } },
  });
  return rows.map((r) => ({ ...r.customer, since: r.startedAt }));
}

/** Assign (repId), reassign (another repId) or unassign (repId null). */
export async function setCustomerRep(actor: AuthContext, customerId: string, raw: unknown, meta: Meta) {
  const v = parseInput(assignmentSchema, raw);
  return withTx(async (tx) => {
    // Lock the customer first: an invoice being posted for this customer waits, and so does a concurrent change.
    await tx.$queryRaw`SELECT "id" FROM "customers" WHERE "id" = ${customerId} FOR UPDATE`;
    const customer = await tx.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw notFound("Customer");
    if (customer.isWalkIn) throw rule("The Walk-in Customer is never assigned to an SR/DSR");
    const current = await tx.customerRepAssignment.findFirst({ where: { customerId, endedAt: null } });
    if (v.repId) {
      const rep = await tx.salesRepresentative.findUnique({ where: { id: v.repId } });
      if (!rep) throw new AppError("VALIDATION_ERROR", "SR/DSR not found", { fieldErrors: { repId: ["SR/DSR not found"] } });
      if (rep.status !== "ACTIVE") throw new AppError("VALIDATION_ERROR", "Only an active SR/DSR can be assigned", { fieldErrors: { repId: ["This SR/DSR is inactive"] } });
      if (current?.repId === v.repId) throw rule("This SR/DSR is already assigned to the customer");
    } else if (!current) {
      throw rule("This customer has no assigned SR/DSR");
    }
    const now = new Date();
    if (current) {
      await tx.customerRepAssignment.update({ where: { id: current.id }, data: { endedAt: now, endedById: actor.user.id, endReason: v.reason } });
    }
    const created = v.repId
      ? await tx.customerRepAssignment.create({ data: { customerId, repId: v.repId, startedAt: now, startedById: actor.user.id, startReason: v.reason } })
      : null;
    const action = !current ? "ASSIGN_REP" : v.repId ? "REASSIGN_REP" : "UNASSIGN_REP";
    await audit(tx, {
      userId: actor.user.id, action, entity: "Customer", entityId: customerId,
      before: { repId: current?.repId ?? null }, after: { repId: v.repId, reason: v.reason, assignmentId: created?.id ?? null }, ...meta,
    });
    return { customerId, repId: v.repId };
  });
}
