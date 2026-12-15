import { describe, expect, it } from "vitest";
import { SETTINGS, settingDefaults, fyCode } from "@/lib/settings-registry";

describe("settings registry", () => {
  it("defaults match the agreed business configuration", () => {
    const d = settingDefaults();
    expect(d["vat.enabled"]).toBe(false); // VAT off by default
    expect(d["vat.defaultRate"]).toBe("0"); // no hardcoded rate
    expect("stock.allowNegative" in d).toBe(false); // negative stock is impossible, not a setting
    expect("stock.backdatedRequiresApproval" in d).toBe(false); // replaced by the strict back-dating rule
    expect(d["purchase.landedCostAllocation"]).toBe("BY_VALUE");
    expect(d["general.currency"]).toBe("BDT");
    expect(d["general.dateFormat"]).toBe("DD-MM-YYYY");
  });

  it("every default passes its own schema", () => {
    for (const [k, def] of Object.entries(SETTINGS)) expect(def.schema.safeParse(def.default).success, k).toBe(true);
  });

  it("VAT and stock policy settings are sensitive", () => {
    for (const k of ["vat.enabled", "vat.defaultRate", "purchase.landedCostAllocation", "payments.overdrawPolicy"] as const) {
      expect((SETTINGS[k] as { sensitive?: boolean }).sensitive).toBe(true);
    }
  });

  it("rejects invalid values", () => {
    expect(SETTINGS["vat.defaultRate"].schema.safeParse("150").success).toBe(false);
    expect(SETTINGS["vat.defaultRate"].schema.safeParse("-1").success).toBe(false);
    expect(SETTINGS["credit.defaultLimitRetail"].schema.safeParse("abc").success).toBe(false);
  });

  it("builds financial-year codes", () => {
    expect(fyCode("2026-07-01", "2027-06-30")).toBe("2627");
    expect(fyCode("2026-01-01", "2026-12-31")).toBe("2026");
  });
});
