import React, { useEffect, useState } from "react";
import { DatePicker } from "antd";
import moment from "moment";
import dayjs from "dayjs";
import { Wrapper } from "./style";

const { RangePicker } = DatePicker;

// Data is always one day behind — cap all ranges at yesterday.
const latestDate = dayjs().subtract(1, "d");

export const rangePresets = [
  {
    label: "Today",
    value: [latestDate, latestDate],
    filterKey: "today",
  },
  {
    label: "Yesterday",
    value: [latestDate.subtract(1, "d"), latestDate.subtract(1, "d")],
    filterKey: "yesterday",
  },
  {
    label: "Last 7 days",
    value: [latestDate.subtract(6, "d"), latestDate],
    filterKey: "last_7_days",
  },
  {
    label: "This week",
    value: [dayjs().startOf("week"), latestDate],
    filterKey: "this_week",
  },
  {
    label: "Last week",
    value: [
      dayjs().subtract(1, "week").startOf("week"),
      dayjs().subtract(1, "week").endOf("week"),
    ],
    filterKey: "last_week",
  },
  {
    label: "Last 30 days",
    value: [latestDate.subtract(29, "d"), latestDate],
    filterKey: "last_30_days",
  },
  {
    label: "This month",
    value: [dayjs().startOf("month"), latestDate],
    filterKey: "this_month",
  },
  {
    label: "Last month",
    value: [
      dayjs().subtract(1, "month").startOf("month"),
      dayjs().subtract(1, "month").endOf("month"),
    ],
    filterKey: "last_month",
  },
  {
    label: "Year to date",
    value: [dayjs().startOf("year"), latestDate],
    filterKey: "year_to_date",
  },
  {
    label: "Life Time",
    value: [dayjs("2020-01-01"), latestDate],
    filterKey: "life_time",
  },
];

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
        disabledDate={(current) => current && current > latestDate.endOf("day")}
        {...rest}
      />
    </Wrapper>
  );
};

export default RangePickerESF;
