/** Phase 6 Step 5 (docs/PHASE6_PLAN.md §18): the audit log's filters are worked out by the database, not in this process. */
import { expect, it, vi } from "vitest";
import { audit } from "@/server/audit";
import { prisma, withTx } from "@/server/db";
import { auditFilterOptions } from "@/server/modules/audit/queries";
import { freshDb } from "../helpers";
import { ownerDb } from "../owner-db";

it("the audit log's filters: every kind and action once, in order; none for an empty log; the log is not read into memory", async () => {
  await freshDb();
  await ownerDb.$transaction([
    ownerDb.$executeRaw`ALTER TABLE "audit_logs" DISABLE TRIGGER USER`, ownerDb.$executeRaw`DELETE FROM "audit_logs"`, ownerDb.$executeRaw`ALTER TABLE "audit_logs" ENABLE TRIGGER USER`,
  ]);
  expect(await auditFilterOptions()).toEqual({ entities: [], actions: [] });
  await withTx(async (tx) => {
    for (const [entity, action] of [["Sale", "POST"], ["Customer", "CREATE"], ["Sale", "CREATE"], ["Product", "UPDATE"], ["Sale", "POST"]]) await audit(tx, { userId: null, action, entity, entityId: "x" });
  });
  const read = vi.spyOn(prisma.auditLog, "findMany");
  expect(await auditFilterOptions()).toEqual({ entities: ["Customer", "Product", "Sale"], actions: ["CREATE", "POST", "UPDATE"] });
  expect(read).not.toHaveBeenCalled();
  read.mockRestore();
});
