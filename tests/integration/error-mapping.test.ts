import { describe, expect, it } from "vitest";
import { toAppError } from "@/server/http/handler";

// Database rule errors: Phase 3 sales rules are shown to the user; Phase 1/2 integrity alarms stay
// INTERNAL (HTTP 500, logged) and never expose their internal ids.
describe("database error mapping", () => {
  it("shows a Phase 3 sales rule's own text as a business-rule refusal", () => {
    const e = toAppError(new Error('... DMS_WALKIN: a Walk-in Customer invoice must be paid in full at posting, without credit'));
    expect(e.code).toBe("BUSINESS_RULE");
    expect(e.message).toBe("A Walk-in Customer invoice must be paid in full at posting, without credit");
    expect(toAppError(new Error("DMS_RETURN_EXCEEDS: a returned line is not on the invoice")).code).toBe("BUSINESS_RULE");
  });

  it("keeps Phase 1/2 integrity alarms internal", () => {
    for (const m of [
      "DMS_INVENTORY_WITHOUT_STOCK: journal entry je-1 moves Inventory by 10 but its stock movements total 0",
      "DMS_GROUP_ACCOUNT: cannot post to group account acc-1",
      "DMS_INACTIVE_ACCOUNT: cannot post to inactive account acc-2",
      "DMS_OPENING_BALANCE_POSTED: the opening balance of suppliers was posted on 2026-07-01 and cannot be changed",
      "DMS_IMPORT_COMMITTED: import imp-1 is posted and cannot be changed or deleted",
    ]) {
      const e = toAppError(new Error(m));
      expect(e.code).toBe("INTERNAL");
      expect(e.message).not.toMatch(/je-1|acc-|imp-1/);
    }
  });

  it("keeps the earlier specific mappings", () => {
    expect(toAppError(new Error("DMS_UNBALANCED_JOURNAL")).code).toBe("UNBALANCED_JOURNAL");
    expect(toAppError(new Error("DMS_IMMUTABLE: posted sales returns cannot be changed or deleted")).code).toBe("CONFLICT");
  });
});
