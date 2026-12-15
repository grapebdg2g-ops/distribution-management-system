import { describe, expect, it } from "vitest";
import { dmyToISO, isoToDMY, todayISO, isValidISODate, addDaysISO, monthStartISO, formatDate, formatDateTime, maskDMY, parseDateInput } from "@/lib/dates";

describe("date helpers", () => {
  it("converts DD-MM-YYYY <-> ISO", () => {
    expect(dmyToISO("15-12-2026")).toBe("2026-12-15");
    expect(isoToDMY("2026-12-15")).toBe("15-12-2026");
  });

  it("rejects impossible dates", () => {
    expect(() => dmyToISO("31-02-2026")).toThrow();
    expect(() => dmyToISO("2026-12-15")).toThrow();
    expect(isValidISODate("2027-02-29")).toBe(false);
    expect(isValidISODate("2028-02-29")).toBe(true);
  });

  it("computes 'today' in Asia/Dhaka (UTC+6)", () => {
    // 20:00 UTC on 15 Dec is 02:00 on 16 Dec in Dhaka.
    expect(todayISO(new Date("2026-12-15T20:00:00Z"))).toBe("2026-12-16");
    expect(todayISO(new Date("2026-12-15T17:59:00Z"))).toBe("2026-12-15");
  });

  it("does date arithmetic on calendar dates", () => {
    expect(addDaysISO("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysISO("2026-03-01", -1)).toBe("2026-02-28");
    expect(monthStartISO("2026-12-15")).toBe("2026-12-01");
  });

  it("formats for display", () => {
    expect(formatDate(new Date("2026-07-01T00:00:00Z"))).toBe("01-07-2026");
    expect(formatDateTime(new Date("2026-12-15T06:30:00Z"))).toBe("15-12-2026 12:30 PM");
  });
});

describe("date field input", () => {
  it("masks typed digits as DD-MM-YYYY", () => {
    expect(maskDMY("0")).toBe("0");
    expect(maskDMY("010")).toBe("01-0");
    expect(maskDMY("0107")).toBe("01-07");
    expect(maskDMY("01072027")).toBe("01-07-2027");
    expect(maskDMY("01/07/2027 extra 99")).toBe("01-07-2027");
  });

  it("parses complete real dates only", () => {
    expect(parseDateInput("01-07-2027")).toBe("2027-07-01");
    expect(parseDateInput("1/7/2027")).toBe("2027-07-01");
    expect(parseDateInput("2027-07-01")).toBe("2027-07-01");
    expect(parseDateInput("29-02-2028")).toBe("2028-02-29");
    expect(parseDateInput("29-02-2027")).toBeNull();
    expect(parseDateInput("31-04-2027")).toBeNull();
    expect(parseDateInput("01-07-27")).toBeNull();
    expect(parseDateInput("07-2027")).toBeNull();
    expect(parseDateInput("")).toBeNull();
  });
});
