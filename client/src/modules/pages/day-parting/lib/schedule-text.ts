/** Plain words for the Day Parting form. Pure. */

/** The day buttons, Monday first. */
export const DAY_LABELS: Record<string, string> = {
  Mon: "Mon", Tue: "Tue", Wed: "Wed", Thu: "Thu", Fri: "Fri", Sat: "Sat", Sun: "Sun",
};

const hh = (h: number): string => String(h).padStart(2, "0");

/**
 * What "Apply Rule" will change. The multiplier is set per whole hour of the grid: the start
 * hour's row through the end hour's row, so "00:00 to 01:00" changes the 00:00 and the 01:00 rows,
 * which is 00:00 to 01:59 on the clock.
 */
export function slotRangeText(startHour: number, endHour: number, singleHour: boolean): string {
  const lo = startHour;
  const hi = singleHour ? startHour : Math.max(startHour, endHour);
  const hours = hi - lo + 1;
  return hours === 1
    ? `Apply Rule sets the multiplier for 1 hour, ${hh(lo)}:00 to ${hh(lo)}:59, on the days you picked.`
    : `Apply Rule sets the multiplier for ${hours} hours, ${hh(lo)}:00 to ${hh(hi)}:59, on the days you picked.`;
}
