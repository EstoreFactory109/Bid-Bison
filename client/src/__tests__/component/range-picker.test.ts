import dayjs from "dayjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("../../apis/make-api-call", () => ({ MakeApiCall: api }));
vi.mock("../../core/auth/tokenStorage", () => ({ getAuthToken: () => ({ token: "t1" }) }));

import {
  getLatestDate,
  loadDataStartDate,
  settleRange,
  sharedPresetKey,
} from "../../component/range-picker";

const day = (s: string) => dayjs(s).startOf("day");
const ymd = (d: dayjs.Dayjs) => d.format("YYYY-MM-DD");

describe("settleRange: a range worked out before the data range loaded", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T12:00:00"));
    localStorage.clear();
  });
  afterEach(() => vi.useRealTimers());

  it("stays as it is while the data range is unknown (yesterday counts as loaded)", () => {
    const range: [dayjs.Dayjs, dayjs.Dayjs] = [day("2026-11-21"), day("2026-12-20")];
    expect(settleRange(range)).toBe(range);
  });

  it("ends on the last loaded day once it is known (That Mouse: reports stopped on 15 Dec)", async () => {
    api.mockResolvedValue({ status: true, data: { data: { from: "2026-09-09", through: "2026-12-15" } } });
    await loadDataStartDate();
    expect(ymd(getLatestDate())).toBe("2026-12-15");

    // A preset is worked out again: the last 30 days up to 15 Dec.
    const preset = settleRange([day("2026-11-21"), day("2026-12-20")], "last_30_days");
    expect(preset.map(ymd)).toEqual(["2026-11-16", "2026-12-15"]);

    // Fixed dates keep their start and end on the last loaded day.
    expect(settleRange([day("2026-12-01"), day("2026-12-20")]).map(ymd)).toEqual(["2026-12-01", "2026-12-15"]);
    // Wholly after it: the one loaded day.
    expect(settleRange([day("2026-12-18"), day("2026-12-20")]).map(ymd)).toEqual(["2026-12-15", "2026-12-15"]);
    // Already inside: the same objects.
    const inside: [dayjs.Dayjs, dayjs.Dayjs] = [day("2026-12-01"), day("2026-12-10")];
    expect(settleRange(inside)).toBe(inside);
  });
});

describe("sharedPresetKey", () => {
  beforeEach(() => localStorage.clear());

  it("names a saved preset, null for fixed dates, the fallback when nothing is saved", () => {
    expect(sharedPresetKey("last_30_days")).toBe("last_30_days");
    expect(sharedPresetKey()).toBeNull();
    localStorage.setItem("dashboard_date_filter", JSON.stringify({ type: "preset", key: "this_month" }));
    expect(sharedPresetKey("last_30_days")).toBe("this_month");
    localStorage.setItem("dashboard_date_filter", JSON.stringify({ type: "custom", start_date: "2026-12-01", end_date: "2026-12-10" }));
    expect(sharedPresetKey("last_30_days")).toBeNull();
  });
});
