import React, { useEffect, useState } from "react";
import { DatePicker } from "antd";
import moment from "moment";
import dayjs from "dayjs";
import { Wrapper } from "./style";
import { MakeApiCall } from "../../apis/make-api-call";
import { getAuthToken } from "../../core/auth/tokenStorage";

const { RangePicker } = DatePicker;

// Data is always at least one day behind: cap all ranges at yesterday, or at the last day
// whose reports have landed when that is earlier (yesterday's usually arrive during the day;
// a range ending on a day not loaded yet reads low against the Ads console).
// Computed on every read (not once at module load) so a tab left open past
// midnight doesn't keep serving the previous day's ranges.
export const getLatestDate = () => {
  const yesterday = dayjs().subtract(1, "d").startOf("day");
  const through = getDataThroughDate();
  return through && through.isBefore(yesterday, "day") ? through : yesterday;
};

type PresetRange = [dayjs.Dayjs, dayjs.Dayjs];

// The first and last day the account has report data (`GET advertising/data-range`). Days
// before the first hold nothing, so the picker refuses them and "Life Time" starts there; the
// last caps getLatestDate. Read per session token (an admin or agency switching accounts gets
// a new token) and again every 30 minutes; null until loaded or when the account has no data
// yet, which means no limit.
let dataStart: dayjs.Dayjs | null = null;
let dataThrough: dayjs.Dayjs | null = null;
let dataStartFor: string | null = null;
let dataLoadedAt = 0;
// Reports land through the day, so the range is read again after this long.
const DATA_RANGE_TTL_MS = 30 * 60_000;
let dataStartLoad: Promise<dayjs.Dayjs | null> | null = null;

const forThisSession = () => !!dataStartFor && dataStartFor === getAuthToken().token;

export const getDataStartDate = (): dayjs.Dayjs | null => (forThisSession() ? dataStart : null);

/** The last day whose reports have landed (`through`), or null when unknown. */
export const getDataThroughDate = (): dayjs.Dayjs | null => (forThisSession() ? dataThrough : null);

export const loadDataStartDate = (): Promise<dayjs.Dayjs | null> => {
  const token = getAuthToken().token;
  if (!token) return Promise.resolve(null);
  if (dataStartFor === token && (dataStartLoad || Date.now() - dataLoadedAt < DATA_RANGE_TTL_MS)) {
    return dataStartLoad ?? Promise.resolve(dataStart);
  }
  if (dataStartFor !== token) {
    dataStart = null;
    dataThrough = null;
  }
  dataStartFor = token;
  dataLoadedAt = Date.now();
  dataStartLoad = (async () => {
    try {
      const res = await MakeApiCall("advertising/data-range", "get", null, true);
      // A failed read keeps what an earlier read found.
      if (!res?.status) return dataStartFor === token ? dataStart : null;
      const range = (res?.data as any)?.data;
      const toDay = (v: unknown) => (typeof v === "string" && dayjs(v).isValid() ? dayjs(v).startOf("day") : null);
      const day = toDay(range?.from);
      if (dataStartFor === token) {
        dataStart = day;
        dataThrough = toDay(range?.through);
      }
      return day;
    } catch {
      return null;
    } finally {
      if (dataStartFor === token) dataStartLoad = null;
    }
  })();
  return dataStartLoad;
};

/** A preset that starts before the first data day starts on it instead (when it reaches it at all). */
const clampToData = ([start, end]: PresetRange): PresetRange => {
  const first = getDataStartDate();
  return first && start.isBefore(first, "day") && !end.isBefore(first, "day") ? [first, end] : [start, end];
};

// Every preset is anchored on the latest day with data (yesterday). There is
// no "Today" preset: today's data has not landed yet, and the old "Today"
// preset actually showed yesterday while "Yesterday" showed the day before.
// Calendar periods ("This week", "This month", ...) are the period containing
// the latest day, so on the 1st "This month" never yields an end-before-start
// range.
const presetDefs: { label: string; filterKey: string; range: (l: dayjs.Dayjs) => PresetRange }[] = [
  { label: "Yesterday", filterKey: "yesterday", range: (l) => [l, l] },
  { label: "Last 7 days", filterKey: "last_7_days", range: (l) => [l.subtract(6, "d"), l] },
  { label: "This week", filterKey: "this_week", range: (l) => [l.startOf("week"), l] },
  {
    label: "Last week",
    filterKey: "last_week",
    range: (l) => [
      l.subtract(1, "week").startOf("week"),
      l.subtract(1, "week").endOf("week"),
    ],
  },
  { label: "Last 30 days", filterKey: "last_30_days", range: (l) => [l.subtract(29, "d"), l] },
  { label: "This month", filterKey: "this_month", range: (l) => [l.startOf("month"), l] },
  {
    label: "Last month",
    filterKey: "last_month",
    range: (l) => [
      l.subtract(1, "month").startOf("month"),
      l.subtract(1, "month").endOf("month"),
    ],
  },
  { label: "Year to date", filterKey: "year_to_date", range: (l) => [l.startOf("year"), l] },
  { label: "Life Time", filterKey: "life_time", range: (l) => [getDataStartDate() ?? dayjs("2020-01-01"), l] },
];

export const rangePresets = presetDefs.map(({ label, filterKey, range }) => ({
  label,
  filterKey,
  get value(): PresetRange {
    return clampToData(range(getLatestDate()));
  },
}));

// ── One date range across pages ──
// The Dashboard, Campaign list and Advertisement Report open on the range the seller last
// picked on any of them (they used to keep their own, so the Dashboard said Nov 1 to 30 while
// the Campaign list said Nov 7 to Dec 6). Stored in the Dashboard's own key and format, so
// the Dashboard needs no change: { type: "preset", key } is re-worked out with today's data,
// { type: "custom", start_date, end_date, prev_* } is fixed dates.
const SHARED_RANGE_KEY = "dashboard_date_filter";

/** The shared range, or null when none was picked yet (or it cannot be read). */
export const readSharedRange = (): PresetRange | null => {
  try {
    const raw = localStorage.getItem(SHARED_RANGE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw);
    if (p?.type === "preset" && p.key) {
      return rangePresets.find((r) => r.filterKey === p.key)?.value ?? null;
    }
    if (p?.type === "custom" && p.start_date && p.end_date) {
      const start = dayjs(p.start_date);
      const end = dayjs(p.end_date);
      return start.isValid() && end.isValid() ? [start, end] : null;
    }
  } catch { /* unreadable: no shared range */ }
  return null;
};

/**
 * The preset the shared range was saved as ("last_30_days", ...), `whenNone` when no range was
 * saved yet, and null for fixed dates.
 */
export const sharedPresetKey = (whenNone: string | null = null): string | null => {
  try {
    const raw = localStorage.getItem(SHARED_RANGE_KEY);
    if (!raw) return whenNone;
    const p = JSON.parse(raw);
    return p?.type === "preset" && typeof p.key === "string" ? p.key : null;
  } catch {
    return whenNone;
  }
};

/**
 * A range worked out before the account's data range had loaded took yesterday as the last
 * loaded day. Once it is known (`loadDataStartDate`), a preset is worked out again and a
 * fixed range that ends after the last loaded day ends on that day instead. That Mouse,
 * 21 Dec 2026: the picker said "to 20 Dec" while its Ads reports stopped on 15 Dec.
 * Unchanged when nothing needs it (the same objects come back).
 */
export const settleRange = (range: PresetRange, presetKey?: string | null): PresetRange => {
  const preset = presetKey ? rangePresets.find((r) => r.filterKey === presetKey) : undefined;
  const next = preset ? preset.value : range;
  const latest = getLatestDate();
  const [start, end] = next;
  const settled: PresetRange = end.isAfter(latest, "day") ? [start.isAfter(latest, "day") ? latest : start, latest] : next;
  return settled[0].isSame(range[0], "day") && settled[1].isSame(range[1], "day") ? range : settled;
};

/** Saves a range picked on a page other than the Dashboard; unchanged dates write nothing. */
export const saveSharedRange = (start?: dayjs.Dayjs | null, end?: dayjs.Dayjs | null): void => {
  if (!start || !end || !dayjs(start).isValid() || !dayjs(end).isValid()) return;
  const cur = readSharedRange();
  if (cur && cur[0].isSame(start, "day") && cur[1].isSame(end, "day")) return;
  const days = dayjs(end).diff(dayjs(start), "day") + 1;
  const prevEnd = dayjs(start).subtract(1, "day");
  try {
    localStorage.setItem(SHARED_RANGE_KEY, JSON.stringify({
      type: "custom",
      start_date: dayjs(start).format("YYYY-MM-DD"),
      end_date: dayjs(end).format("YYYY-MM-DD"),
      prev_start_date: prevEnd.subtract(days - 1, "day").format("YYYY-MM-DD"),
      prev_end_date: prevEnd.format("YYYY-MM-DD"),
    }));
  } catch { /* storage full or blocked: pages keep their own range */ }
};

const RangePickerESF = (props) => {
  const { presets, id, value, onPresetSelect, ...rest } = props;
  const [isOpen, setIsOpen] = useState(false);
  const [firstDay, setFirstDay] = useState<dayjs.Dayjs | null>(getDataStartDate);

  useEffect(() => {
    let live = true;
    loadDataStartDate().then((d) => { if (live) setFirstDay(d); });
    return () => { live = false; };
  }, []);

  const activePresets = (presets || rangePresets).map((p) => ({
    ...p,
    ...(onPresetSelect && p.filterKey ? { onClick: () => onPresetSelect(p.filterKey) } : {}),
  }));

  const getformat = (value) => {
    return moment(value).format("YYYY-MM-DD");
  };

  useEffect(() => {
    const element = document
      .getElementsByClassName(id)?.[0]
      ?.getElementsByClassName("ant-picker-presets");

    if (element && isOpen) {
      const isActive = (activePresets || [])
        ?.map((d) => {
          const presetsDates = d?.value;
          return {
            ...d,
            selected:
              getformat(presetsDates?.[0]?.$d) === getformat(value?.[0]?.$d) &&
              getformat(presetsDates?.[1]?.$d) === getformat(value?.[1]?.$d),
          };
        })
        .findIndex((d) => d?.selected === true);
      const nodes = element?.[0]?.childNodes?.[0]?.childNodes;
      let rangeList =
        isActive === -1 ? nodes?.[nodes?.length - 1] : nodes?.[isActive];
      const pastSelected = document
        .getElementsByClassName(id)?.[0]
        ?.querySelectorAll(".antd_selected_presets_date");

      if (pastSelected?.length !== 0) {
        pastSelected?.[0]?.classList.remove("antd_selected_presets_date");
      }
      (rangeList as HTMLElement | undefined)?.classList.add("antd_selected_presets_date");
    }
  }, [isOpen]);

  return (
    <Wrapper>
      <RangePicker
        presets={activePresets}
        value={value}
        id={id}
        classNames={{ popup: { root: id } }}
        onOpenChange={() => setIsOpen(!isOpen)}
        size="large"
        disabledDate={(current) =>
          !!current && (current > getLatestDate().endOf("day") || (!!firstDay && current.isBefore(firstDay, "day")))
        }
        {...rest}
      />
    </Wrapper>
  );
};

export default RangePickerESF;
