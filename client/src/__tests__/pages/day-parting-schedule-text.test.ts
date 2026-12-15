import { describe, expect, it } from "vitest";
import { DAY_LABELS, slotRangeText } from "../../modules/pages/day-parting/lib/schedule-text";

describe("Day Parting form words", () => {
  it("spells Sunday like the other days", () => {
    expect(Object.values(DAY_LABELS)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
  });

  it("says which clock hours Apply Rule changes", () => {
    expect(slotRangeText(0, 1, false)).toBe("Apply Rule sets the multiplier for 2 hours, 00:00 to 01:59, on the days you picked.");
    expect(slotRangeText(5, 9, true)).toBe("Apply Rule sets the multiplier for 1 hour, 05:00 to 05:59, on the days you picked.");
  });
});
