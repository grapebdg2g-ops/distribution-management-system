import { monthLabel } from "./salary-calc";
import { shiftMonth } from "./target-calc";
import { todayISO } from "./dates";

/** The last `count` months for a filter box, newest first. */
export const monthOptions = (count = 36) => Array.from({ length: count }, (_, i) => shiftMonth(todayISO().slice(0, 7), -i)).map((v) => ({ value: v, label: monthLabel(`${v}-01`) }));
