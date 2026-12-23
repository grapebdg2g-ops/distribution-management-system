/**
 * Phase 5 Step 6c (docs/PHASE5_STEP6C_PLAN.md §9 rows 1, 6, 9, 21, 31, 45): pure salary rules.
 */
import { describe, expect, it } from "vitest";
import {
  approvableFrom, eligibleForMonth, lineTotals, monthLabel, needsDateCheck, nextDayISO, reversalNeedsApproval, salaryMonthBounds, salaryMonthClosed,
} from "@/lib/salary-calc";
import { todayISO } from "@/lib/dates";
import { structureSchema } from "@/lib/validation/salary";

const nov = salaryMonthBounds("2026-11");

describe("salary month bounds and P7", () => {
  it("bounds include leap February and 31-day months", () => {
    expect(salaryMonthBounds("2028-02")).toEqual({ monthStart: "2028-02-01", periodEnd: "2028-02-29" });
    expect(salaryMonthBounds("2027-02").periodEnd).toBe("2027-02-28");
    expect(nov).toEqual({ monthStart: "2026-11-01", periodEnd: "2026-11-30" });
    expect(nextDayISO("2026-12-31")).toBe("2027-01-01");
  });

  it("a month is approvable from the next month's 1st, not on its last day", () => {
    expect(salaryMonthClosed("2026-11-30", "2026-11-30")).toBe(false);
    expect(salaryMonthClosed("2026-11-30", "2026-12-01")).toBe(true);
    expect(approvableFrom("2026-11-30")).toBe("2026-12-01");
  });

  it("uses the Asia/Dhaka date: 17:59 UTC on the last day is still that day, 18:00 UTC is the 1st", () => {
    const before = todayISO(new Date("2026-11-30T17:59:00Z"));
    const after = todayISO(new Date("2026-11-30T18:00:00Z"));
    expect(before).toBe("2026-11-30");
    expect(after).toBe("2026-12-01");
    expect(salaryMonthClosed(nov.periodEnd, before)).toBe(false);
    expect(salaryMonthClosed(nov.periodEnd, after)).toBe(true);
  });
});

describe("eligibility (S5) and the check-dates list (OD-6)", () => {
  const e = (joinDate: string | null, exitDate: string | null = null) => ({ joinDate, exitDate });
  it("joined on the last day or left on the first day is included; left the day before or joined the day after is not", () => {
    expect(eligibleForMonth(e("2026-11-30"), nov.monthStart, nov.periodEnd)).toBe(true);
    expect(eligibleForMonth(e("2026-01-01", "2026-11-01"), nov.monthStart, nov.periodEnd)).toBe(true);
    expect(eligibleForMonth(e("2026-01-01", "2026-10-31"), nov.monthStart, nov.periodEnd)).toBe(false);
    expect(eligibleForMonth(e("2026-12-01"), nov.monthStart, nov.periodEnd)).toBe(false);
    expect(eligibleForMonth(e(null), nov.monthStart, nov.periodEnd)).toBe(false);
  });

  it("only active employees excluded by a missing join date or an old exit date need a date check", () => {
    expect(needsDateCheck({ ...e(null), status: "ACTIVE" }, nov.monthStart, nov.periodEnd)).toBe(true);
    expect(needsDateCheck({ ...e("2025-01-01", "2026-06-30"), status: "ACTIVE" }, nov.monthStart, nov.periodEnd)).toBe(true);
    expect(needsDateCheck({ ...e("2025-01-01", "2026-06-30"), status: "INACTIVE" }, nov.monthStart, nov.periodEnd)).toBe(false);
    expect(needsDateCheck({ ...e("2026-12-05"), status: "ACTIVE" }, nov.monthStart, nov.periodEnd)).toBe(false); // joins later: not a data problem
    expect(needsDateCheck({ ...e("2026-01-01"), status: "ACTIVE" }, nov.monthStart, nov.periodEnd)).toBe(false); // eligible
  });
});

describe("line totals and the reversal threshold", () => {
  it("adds allowances and subtracts deductions exactly, with no float error", () => {
    expect(lineTotals("30000.10", [{ type: "ALLOWANCE", amount: "0.20" }, { type: "ALLOWANCE", amount: "1999.70" }, { type: "DEDUCTION", amount: "500.05" }]))
      .toEqual({ allowances: "1999.90", deductions: "500.05", net: "31499.95", negative: false });
    expect(lineTotals("100", [{ type: "DEDUCTION", amount: "100" }])).toMatchObject({ net: "0.00", negative: false });
    expect(lineTotals("100", [{ type: "DEDUCTION", amount: "100.01" }])).toMatchObject({ negative: true });
  });

  it("at the threshold the reversal is direct; one paisa above it needs approval", () => {
    expect(reversalNeedsApproval("50000.00", "50000")).toBe(false);
    expect(reversalNeedsApproval("50000.01", "50000")).toBe(true);
  });

  it("labels months and validates structures: first of month only, at most 2 decimals", () => {
    expect(monthLabel("2026-11-01")).toBe("Nov 2026");
    const base = { employeeId: "e1", effectiveFrom: "2026-11-01", gross: "1000", components: [] };
    expect(structureSchema.safeParse(base).success).toBe(true);
    expect(structureSchema.safeParse({ ...base, effectiveFrom: "2026-11-02" }).success).toBe(false);
    expect(structureSchema.safeParse({ ...base, gross: "1000.005" }).success).toBe(false);
    expect(structureSchema.safeParse({ ...base, components: [{ name: "Food", type: "ALLOWANCE", amount: "0" }] }).success).toBe(false);
  });
});
