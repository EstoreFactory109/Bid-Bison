import React, { useEffect, useState } from "react";
import { DatePicker } from "antd";
import moment from "moment";
import dayjs from "dayjs";
import { Wrapper } from "./style";

const { RangePicker } = DatePicker;

// Data is always one day behind — cap all ranges at yesterday.
// Computed on every read (not once at module load) so a tab left open past
// midnight doesn't keep serving the previous day's ranges.
export const getLatestDate = () => dayjs().subtract(1, "d").startOf("day");

type PresetRange = [dayjs.Dayjs, dayjs.Dayjs];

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
  { label: "Life Time", filterKey: "life_time", range: (l) => [dayjs("2020-01-01"), l] },
];

export const rangePresets = presetDefs.map(({ label, filterKey, range }) => ({
  label,
  filterKey,
  get value(): PresetRange {
    return range(getLatestDate());
  },
}));

const RangePickerESF = (props) => {
  const { presets, id, value, onPresetSelect, ...rest } = props;
  const [isOpen, setIsOpen] = useState(false);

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
        disabledDate={(current) => current && current > getLatestDate().endOf("day")}
        {...rest}
      />
    </Wrapper>
  );
};

export default RangePickerESF;
