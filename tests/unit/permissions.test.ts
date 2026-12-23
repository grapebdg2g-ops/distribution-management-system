import { describe, expect, it } from "vitest";
import { DEFAULT_ROLES, MODULES, ROLE_CODES, allPermissionKeys, isValidPermission } from "@/lib/permissions";
import { NAV } from "@/lib/nav";

describe("permission catalogue", () => {
  it("defines the 7 required default roles", () => {
    expect(ROLE_CODES).toEqual(["SUPER_ADMIN", "ADMIN", "ACCOUNTANT", "MANAGER", "SALES_MANAGER", "SALES_REPRESENTATIVE", "DATA_ENTRY_OPERATOR"]);
  });

  it("only grants permissions that exist", () => {
    const valid = new Set(allPermissionKeys());
    for (const code of ROLE_CODES) for (const p of DEFAULT_ROLES[code].permissions) expect(valid.has(p), `${code} ${p}`).toBe(true);
  });

  it("super admin holds everything", () => {
    expect(new Set(DEFAULT_ROLES.SUPER_ADMIN.permissions).size).toBe(allPermissionKeys().length);
  });

  it("data entry operators cannot post or approve anything", () => {
    expect(DEFAULT_ROLES.DATA_ENTRY_OPERATOR.permissions.some((p) => p.endsWith(":POST") || p.endsWith(":APPROVE"))).toBe(false);
  });

  it("sales representatives cannot see accounting or settings", () => {
    const p = DEFAULT_ROLES.SALES_REPRESENTATIVE.permissions;
    expect(p.some((k) => k.startsWith("accounting:") || k.startsWith("settings:") || k.startsWith("users:"))).toBe(false);
  });

  it("only Admin-level roles may change sensitive settings", () => {
    const holders = ROLE_CODES.filter((c) => DEFAULT_ROLES[c].permissions.includes("settings:APPROVE"));
    expect(holders).toEqual(["SUPER_ADMIN", "ADMIN"]);
  });

  it("validates module/action pairs", () => {
    expect(isValidPermission("sales", "POST")).toBe(true);
    expect(isValidPermission("dashboard", "DELETE")).toBe(false);
    expect(isValidPermission("nope", "VIEW")).toBe(false);
  });

  it("has the 15 sidebar sections, each bound to a real module", () => {
    expect(NAV).toHaveLength(15);
    for (const item of NAV) expect(item.module in MODULES).toBe(true);
  });
});

describe("Phase 5 permissions (docs/PHASE5_PLAN.md §8)", () => {
  const PHASE5 = (k: string) => k.startsWith("salary:") || k.startsWith("field_collections:");

  it("keeps every Phase 1–4 default grant exactly as it was (B3, P5-Q19)", async () => {
    const frozen = (await import("../fixtures/phase4-default-role-grants.json")).default as Record<string, string[]>;
    for (const code of ROLE_CODES) {
      expect([...DEFAULT_ROLES[code].permissions].filter((k) => !PHASE5(k)).sort(), code).toEqual(frozen[code]);
    }
  });

  it("salary is a separate module held only by Super Admin, Admin and Accountant (B2)", () => {
    const holders = ROLE_CODES.filter((c) => DEFAULT_ROLES[c].permissions.some((k) => k.startsWith("salary:")));
    expect(holders).toEqual(["SUPER_ADMIN", "ADMIN", "ACCOUNTANT"]);
    expect(DEFAULT_ROLES.ACCOUNTANT.permissions.filter((k) => k.startsWith("salary:")).sort())
      .toEqual(["salary:APPROVE", "salary:CREATE", "salary:EXPORT", "salary:POST", "salary:PRINT", "salary:VIEW"]);
    // The Manager keeps its staff grants, which never reveal salaries.
    expect(DEFAULT_ROLES.MANAGER.permissions).toContain("staff:EDIT");
  });

  it("field-collection entry is its own key, not sr:CREATE, for the Sales Representative, Admin and Accountant (B3, C2)", () => {
    expect(MODULES.field_collections.actions).toEqual(["CREATE"]);
    const holders = ROLE_CODES.filter((c) => DEFAULT_ROLES[c].permissions.includes("field_collections:CREATE"));
    expect(holders).toEqual(["SUPER_ADMIN", "ADMIN", "ACCOUNTANT", "SALES_REPRESENTATIVE"]);
    // The Sales Representative still cannot create reps, post or approve anything.
    const p = DEFAULT_ROLES.SALES_REPRESENTATIVE.permissions;
    expect(p).not.toContain("sr:CREATE");
    expect(p.some((k) => k.endsWith(":POST") || k.endsWith(":APPROVE"))).toBe(false);
  });
});
