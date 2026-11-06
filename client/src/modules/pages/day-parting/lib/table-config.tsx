import { Input, InputNumber, Select, Skeleton, Spin } from "antd";
import React, { useEffect, useRef, useState } from "react";
import { MakeApiCall } from "../../../../apis/make-api-call";
import EsfTable from "../../../../component/esf-table";
import { DisplayNotification, NumberWithCommas } from "../../../../config";
import { DOW_OF, HeatCellWrap, SalesHeatLegend, heatCellStyle, useSalesHeatmap } from "./sales-heatmap";

function HourStepper({
  value,
  min,
  max,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (ref.current && document.activeElement !== ref.current) {
      ref.current.value = String(value).padStart(2, "0");
    }
  }, [value]);

  const step = (delta: number) => {
    const next = Math.max(min, Math.min(max, value + delta));
    onChange(next);
    if (ref.current) ref.current.value = String(next).padStart(2, "0");
  };

  const handleBlur = () => {
    if (!ref.current) return;
    const n = parseInt(ref.current.value, 10);
    const v = isNaN(n) ? value : Math.max(min, Math.min(max, n));
    onChange(v);
    ref.current.value = String(v).padStart(2, "0");
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.replace(/\D/g, "").slice(0, 2);
    e.target.value = raw;
    const n = parseInt(raw, 10);
    if (!isNaN(n) && n >= min && n <= max) onChange(n);
  };

  const btn = (disabled: boolean): React.CSSProperties => ({
    width: 28, border: "none", background: "transparent", fontSize: 18,
    flexShrink: 0, cursor: disabled ? "not-allowed" : "pointer",
    color: "var(--color-text-primary)", opacity: disabled ? 0.35 : 1,
    display: "flex", alignItems: "center", justifyContent: "center",
  });

  return (
    <div style={{
      display: "inline-flex", alignItems: "stretch",
      border: "1px solid var(--color-border)", borderRadius: 6,
      height: 40, overflow: "hidden", background: "var(--color-surface)",
    }}>
      <button type="button"
        onMouseDown={(e) => { e.preventDefault(); step(-1); }}
        style={{ ...btn(value <= min), borderRight: "1px solid var(--color-border)" }}
      >−</button>
      <input
        ref={ref}
        type="text"
        inputMode="numeric"
        defaultValue={String(value).padStart(2, "0")}
        onChange={handleChange}
        onBlur={handleBlur}
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "ArrowUp") { e.preventDefault(); step(1); }
          if (e.key === "ArrowDown") { e.preventDefault(); step(-1); }
        }}
        style={{
          width: 50, textAlign: "center", border: "none", outline: "none",
          background: "transparent", color: "var(--color-text-primary)",
          fontSize: 16, fontWeight: 600, padding: 0,
        }}
      />
      <button type="button"
        onMouseDown={(e) => { e.preventDefault(); step(1); }}
        style={{ ...btn(value >= max), borderLeft: "1px solid var(--color-border)" }}
      >+</button>
    </div>
  );
}

const DaypartingConfiguration = (props) => {
  const {
    setIsOpenDaypartingConfig,
    flag,
    setFlag,
    updateData,
    setUpdateData,
    onSuccess,
    // allCampaign,
    selected_marketplace,
    isAgencyBroadcast = false,
  } = props;
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [selectedCampaign, setSelectedCampaign] = useState(null);
  const [profileName, setProfileName] = useState("");
  const [allCampaign, setAllCampaign] = useState([]);
  const [selectedCampaignType, setSelectedCampaignType] = useState([
    "SPONSORED_PRODUCTS",
    "SPONSORED_DISPLAY",
    "SPONSORED_BRANDS",
    "SPONSORED_TV",
  ]);
  const [allCampaignListDetails, setAllCampaignListDetails] = useState([]);
  const [ad_group_list, set_ad_group_list] = useState([]);
  const [selected_ad_group_list, set_selected_ad_group_list] = useState([]);
  const [keyword_type_list, set_keyword_type_list] = useState([]);
  const [selected_keyword_type_list, set_selected_keyword_type_list] = useState(
    []
  );
  const [keyword_list, set_keyword_list] = useState([]);
  const [selected_keyword_list, set_selected_keyword_list] = useState([]);

  const hours = [
    "12am",
    "1am",
    "2am",
    "3am",
    "4am",
    "5am",
    "6am",
    "7am",
    "8am",
    "9am",
    "10am",
    "11am",
    "12pm",
    "1pm",
    "2pm",
    "3pm",
    "4pm",
    "5pm",
    "6pm",
    "7pm",
    "8pm",
    "9pm",
    "10pm",
    "11pm",
  ];

  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  const initialBidMultipliers = {
    Mon: Array(24).fill(1),
    Tue: Array(24).fill(1),
    Wed: Array(24).fill(1),
    Thu: Array(24).fill(1),
    Fri: Array(24).fill(1),
    Sat: Array(24).fill(1),
    Sun: Array(24).fill(1),
  };

  // Initialize state with the bid multipliers
  const [dataSource, setDataSource] = useState(() => {
    return hours.map((hour, index) => {
      const row = {
        key: index,
        time: hour,
      };

      days.forEach((day) => {
        row[day] = initialBidMultipliers[day][index];
      });
      console.log(row, "--row");
      return row;
    });
  });
  const [nextStepLoading, setNextStepLoading] = useState({
    ad_group_loading: false,
    keyword_type_loading: false,
    keyword_loading: false,
  });

  // ── Rule builder state ──────────────────────────────────────────────────────
  const [selectedDays, setSelectedDays]   = useState<string[]>([]);
  const [startHour, setStartHour]         = useState<number>(0);
  const [startMinute, setStartMinute]     = useState<number>(0);
  const [endHour, setEndHour]             = useState<number>(1);
  const [endMinute, setEndMinute]         = useState<number>(0);
  const [singleHour, setSingleHour]       = useState<boolean>(false);
  const [bidValue, setBidValue]           = useState<number>(1.0);
  // cellFills: "hourIndex_day" → [startFrac, endFrac] (0-1) for partial-hour coloring
  const [cellFills, setCellFills]         = useState<Map<string, [number, number]>>(new Map());
  // Busy sales hours behind the grid (lib/sales-heatmap.tsx); not for agency broadcasts,
  // which have no single marketplace or campaign set.
  const [showSales, setShowSales] = useState(true);
  const { heatmap, loading: heatLoading } = useSalesHeatmap(
    selected_marketplace,
    (selectedCampaign ?? []).map((c: any) => String(c?.campaign_id ?? "")).filter(Boolean),
    showSales && !isAgencyBroadcast
  );
  const heatOn = showSales && !isAgencyBroadcast && !!heatmap?.enough;
  useEffect(() => {
    if (flag === "update" || flag === "view" || flag === "clone") {
      setLoading(true);
      GetDayPartingConfig(updateData?.id);
    } else {
      setLoading(false);
      if (!isAgencyBroadcast) {
        GetAllCampaign(selected_marketplace, selectedCampaignType);
      }
      setNextStepLoading({
        ad_group_loading: false,
        keyword_type_loading: false,
        keyword_loading: false,
      });
    }
  }, []);

  useEffect(() => {
    if (selected_marketplace && selectedCampaignType && !isAgencyBroadcast) {
      setAllCampaign([]);
      GetAllCampaign(selected_marketplace, selectedCampaignType);
    }
  }, [selected_marketplace]);

  const GetAllCampaign = async (marketplace_id, campaign_type) => {
    const result = campaign_type;
    const response = await MakeApiCall(
      `advertising/get-all-campaigns?state=ENABLED&marketplace_id=${marketplace_id}&campaign_type=${result}`,
      `GET`,
      null,
      true
    );
    if (response?.status) {
      const respBody = response?.data as any;
      const campaignArr = Array.isArray(respBody) ? respBody : (respBody?.data ?? respBody?.records ?? []);
      setAllCampaign(campaignArr);
      if (flag === "create") {
        setSelectedCampaign(campaignArr);
      }
      // if (flag === "update" || flag === "view" || flag === "clone") {
      //   setLoading(true);
      //   GetDayPartingConfig(updateData?.id);
      // } else {
      //   setLoading(false);
      //   // setSelectedCampaign(response?.data);
      // }
      // setSelectedCampaign(response?.data);
      //  const campaignIds = response?.data?.map((d) => {
      //    return d?.campaign_id;
      //  });
      //  GetAllCampaignListDetails("ad_group", campaign_type, campaignIds);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const GetAllCampaignListDetails = async (
    dropdown_type,
    campaign_type,
    campaignIds = null,
    adGroupList = null,
    keywordType = null
  ) => {
    const response = await MakeApiCall(
      `day-parting/get-keyword-list?type=${dropdown_type}&campaign_type=${campaign_type}&campaign_ids=${JSON.stringify(
        campaignIds
      )}&ad_group_ids=${JSON.stringify(
        adGroupList
      )}&keyword_type=${JSON.stringify(keywordType)}&keyword`,
      `GET`,
      null,
      true
    );
    if (response?.status) {
      if (dropdown_type === "ad_group") {
        setNextStepLoading({ ...nextStepLoading, ad_group_loading: false });
        set_ad_group_list(response?.data);
      } else if (dropdown_type === "keyword_type") {
        setNextStepLoading({ ...nextStepLoading, keyword_type_loading: false });
        set_keyword_type_list(response?.data);
      } else if (dropdown_type === "keyword") {
        setNextStepLoading({ ...nextStepLoading, keyword: false });
        set_keyword_list(response?.data);
      }
      setAllCampaignListDetails(response?.data);
    } else {
      if (dropdown_type === "ad_group") {
        setNextStepLoading({ ...nextStepLoading, ad_group_loading: false });
      } else if (dropdown_type === "keyword_type") {
        setNextStepLoading({ ...nextStepLoading, keyword_type_loading: false });
      } else if (dropdown_type === "keyword") {
        setNextStepLoading({ ...nextStepLoading, keyword: false });
      }
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const GetDayPartingConfig = async (id) => {
    const response = await MakeApiCall(
      `day-parting/get-day-parting-configuration/${id}`,
      `GET`,
      null,
      true
    );
    if (response?.status) {
      setLoading(false);
      const newProfileName =
        flag === "clone"
          ? `${response?.data?.profile_name} - Clone`
          : response?.data?.profile_name;
      const newCampaignType = response?.data?.campaign_type?.split(",");
      setSelectedCampaignType(newCampaignType);
      GetAllDropdownData(response?.data);
      setDataSource(response?.data?.configuration_data);
      setProfileName(newProfileName);
      setSelectedCampaign(response?.data?.campaign_list);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const GetAllDropdownData = (data) => {
    GetAllCampaign(selected_marketplace, data?.campaign_type);
    setSelectedCampaign(data?.campaign_list);

    setNextStepLoading({ ...nextStepLoading, ad_group_loading: true });
    const campaignList = data?.campaign_list?.map((d) => d?.campaign_id);
    GetAdGroupListOnEdit(campaignList, data?.campaign_type);
    set_selected_ad_group_list(data?.ad_group_list);

    setNextStepLoading({ ...nextStepLoading, keyword_type_loading: true });
    const adGroupList = data?.ad_group_list?.map((d) => d?.ad_group_id);
    GetKeywordTypeListOnEdit(campaignList, adGroupList, data?.campaign_type);
    set_selected_keyword_type_list(data?.keyword_type_list);

    setNextStepLoading({ ...nextStepLoading, keyword_loading: true });
    const keywordTypeList = data?.keyword_type_list?.map(
      (d) => d?.keyword_type
    );
    GetKeywordListOnEdit(
      campaignList,
      adGroupList,
      keywordTypeList,
      data?.campaign_type
    );
    set_selected_keyword_list(data?.keyword_list);
  };

  const GetAdGroupListOnEdit = async (campaignIds, campaign_type) => {
    const response = await MakeApiCall(
      `day-parting/get-keyword-list?type=ad_group&campaign_type=${campaign_type}&campaign_ids=${JSON.stringify(
        campaignIds
      )}&ad_group_ids=&keyword_type=&keyword`,
      `GET`,
      null,
      true
    );
    if (response?.status) {
      set_ad_group_list(response?.data);
      setNextStepLoading({ ...nextStepLoading, ad_group_loading: false });
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };
  const GetKeywordTypeListOnEdit = async (
    campaignIds,
    adGroupList,
    campaign_type
  ) => {
    const response = await MakeApiCall(
      `day-parting/get-keyword-list?type=keyword_type&campaign_type=${campaign_type}&campaign_ids=${JSON.stringify(
        campaignIds
      )}&ad_group_ids=${JSON.stringify(adGroupList)}&keyword_type=&keyword`,
      `GET`,
      null,
      true
    );
    if (response?.status) {
      set_keyword_type_list(response?.data);
      setNextStepLoading({ ...nextStepLoading, keyword_type_loading: false });
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };
  const GetKeywordListOnEdit = async (
    campaignIds,
    adGroupList,
    keywordTypeList,
    campaign_type
  ) => {
    const response = await MakeApiCall(
      `day-parting/get-keyword-list?type=keyword&campaign_type=${campaign_type}&campaign_ids=${JSON.stringify(
        campaignIds
      )}&ad_group_ids=${JSON.stringify(
        adGroupList
      )}&keyword_type=${JSON.stringify(keywordTypeList)}&keyword`,
      `GET`,
      null,
      true
    );
    if (response?.status) {
      set_keyword_list(response?.data);
      setNextStepLoading({ ...nextStepLoading, keyword: false });
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  // Handle input changes
  const handleInputChange = (value, day, hourIndex) => {
    // Update the specific value in the data source state
    const newDataSource = [...dataSource];
    newDataSource[hourIndex][day] = value;
    setDataSource(newDataSource);
  };

  // const handleInputChange = (value, day, hourIndex) => {
  //   const newDataSource = [...dataSource];

  //   // Multiply the value by the time row input and the day column input
  //   const timeMultiplier = rowInputs[hours[hourIndex]];
  //   const dayMultiplier = headerInputs[day];

  //   const multipliedValue = value * timeMultiplier * dayMultiplier;

  //   newDataSource[hourIndex][day] = multipliedValue;
  //   setDataSource(newDataSource);
  // };

  // Apply selected days × time range × bid value onto the grid
  const handleApplyRule = () => {
    if (selectedDays.length === 0) return;
    const lo = startHour;
    const hi = singleHour ? startHour : Math.max(startHour, endHour);
    setDataSource((prev) =>
      prev.map((row, hourIndex) => {
        if (hourIndex < lo || hourIndex > hi) return row;
        const newRow = { ...row };
        selectedDays.forEach((day) => { newRow[day] = bidValue; });
        return newRow;
      })
    );
    // Track partial-hour fills for the boundary rows
    setCellFills((prev) => {
      const next = new Map(prev);
      for (const day of selectedDays) {
        for (let h = lo; h <= hi; h++) {
          // start fraction: how far into the hour the range begins
          const sf = h === lo ? startMinute / 60 : 0;
          // end fraction: how far into the hour the range ends
          const ef = h === hi && !singleHour ? endMinute / 60 : 1;
          next.set(`${h}_${day}`, [sf, ef]);
        }
      }
      return next;
    });
  };

  const resetAll = () => {
    setDataSource(
      hours.map((hour, index) => {
        const row: any = { key: index, time: hour };
        days.forEach((day) => { row[day] = 1; });
        return row;
      })
    );
    setCellFills(new Map());
  };

  const DAY_LABELS: Record<string, string> = {
    Mon: "Mon", Tue: "Tue", Wed: "Wed", Thu: "Thu", Fri: "Fri", Sat: "Sat", Sun: "Su",
  };

  const columns = [
    {
      title: (
        flag !== "view" ? (
          <button className="btn btn-sm btn-light-danger" onClick={resetAll}>
            Reset All
          </button>
        ) : <span />
      ),
      dataIndex: "time",
      key: "time",
      width: 66,
      render: (time: string) => (
        <span className="fw-semibold" style={{ fontSize: 13, color: "var(--color-text-muted)" }}>
          {time}
        </span>
      ),
    },
    ...days.map((day) => ({
      title: (
        <span style={{ fontSize: 13, fontWeight: 700, color: "var(--color-text-secondary)" }}>
          {DAY_LABELS[day]}
        </span>
      ),
      align: "center" as const,
      dataIndex: day,
      key: day,
      width: 62,
      render: (value: number, record: any) => {
        const v = Number(value);
        const hasColor = v !== 1;
        const [sf, ef] = cellFills.get(`${record.key}_${day}`) ?? [0, 1];
        const fillColor =
          v === 0   ? "rgba(255,193,7,0.55)"  :
          v > 1     ? "rgba(40,199,111,0.55)" :
          v < 1     ? "rgba(229,72,77,0.45)"  : "transparent";
        const textColor =
          v === 0   ? "#B45309"  :
          v > 1     ? "#15803D"  :
          v < 1     ? "#BE123C"  : "var(--color-text-muted)";
        const heat = heatOn ? heatCellStyle(heatmap?.cells?.[DOW_OF[day]]?.[record.key]) : {};
        return (
          <HeatCellWrap map={heatOn ? heatmap : null} day={day} hour={record.key}>
          <div style={{
            position: "relative",
            padding: "4px 4px",
            border: "1px solid rgba(128,128,128,0.15)",
            borderRadius: 4,
            textAlign: "center" as const,
            fontSize: 13,
            fontWeight: hasColor ? 700 : 400,
            overflow: "hidden",
            color: textColor,
            lineHeight: "22px",
            ...heat,
          }}>
            {hasColor && (
              <div style={{
                position: "absolute",
                top: 0, bottom: 0,
                left: `${sf * 100}%`,
                width: `${(ef - sf) * 100}%`,
                background: fillColor,
                pointerEvents: "none",
              }} />
            )}
            <span style={{ position: "relative", zIndex: 1 }}>
              {v.toFixed(v % 1 === 0 ? 0 : 1)}x
            </span>
          </div>
          </HeatCellWrap>
        );
      },
    })),
  ];

  const getTime = (data) => {
    const timeObj = {
      "12am": "00:00",
      "1am": "01:00",
      "2am": "02:00",
      "3am": "03:00",
      "4am": "04:00",
      "5am": "05:00",
      "6am": "06:00",
      "7am": "07:00",
      "8am": "08:00",
      "9am": "09:00",
      "10am": "10:00",
      "11am": "11:00",
      "12pm": "12:00",
      "1pm": "13:00",
      "2pm": "14:00",
      "3pm": "15:00",
      "4pm": "16:00",
      "5pm": "17:00",
      "6pm": "18:00",
      "7pm": "19:00",
      "8pm": "20:00",
      "9pm": "21:00",
      "10pm": "22:00",
      "11pm": "23:00",
    };
    return timeObj[data];
  };

  const getDay = (data) => {
    const dayObj = {
      Mon: "monday",
      Tue: "tuesday",
      Wed: "wednesday",
      Thu: "thursday",
      Fri: "friday",
      Sat: "saturday",
      Sun: "sunday",
    };
    return dayObj[data];
  };

  const saveChanges = () => {
    if (!profileName?.trim()) {
      DisplayNotification("error", "Error", "Please enter a profile name.");
      return;
    }
    setSaving(true);

    // Agency broadcast — POST to broadcast endpoint, skip campaign selection entirely
    if (isAgencyBroadcast) {
      const campType = (Array.isArray(selectedCampaignType) ? selectedCampaignType[0] : selectedCampaignType) || "SPONSORED_PRODUCTS";
      const daysArr = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
      const jsonData = daysArr.flatMap((d) =>
        dataSource.map((ds) => ({
          day_name: getDay(d),
          time_value: getTime(ds?.time),
          cell_value: ds?.[d],
        }))
      );
      const broadcastPayload = {
        name: profileName,
        campaign_type: campType,
        marketplace_id: "ALL",
        days_data: Object.fromEntries(days.map((d) => [d, 1])),
        timing_data: Object.fromEntries(hours.map((h) => [h, 1])),
        dayparting_configuration: jsonData,
      };
      SaveDayPartingData("agency/broadcast/day-parting", "post", broadcastPayload);
      return;
    }

    const getCampaignList = selectedCampaign?.map((sc) => {
      const ad_group_filter = selected_ad_group_list?.filter(
        (ag) => ag.campaign_id === sc.campaign_id
      );
      const keyword_type_filter = selected_keyword_type_list?.filter(
        (kt) => kt.campaign_id === sc.campaign_id
      );
      const keyword_filter = selected_keyword_list?.filter(
        (k) => k.campaign_id === sc.campaign_id
      );
      return {
        campaign_type: sc?.campaign_type,
        campaign_name: sc?.campaign_name,
        campaign_id: sc?.campaign_id,
        marketplace_id: selected_marketplace,
        ad_group: ad_group_filter?.map((af) => {
          return {
            campaign_id: sc?.campaign_id,
            ad_group_id: af?.ad_group_id,
            ad_group_name: af?.ad_group_name,
          };
        }),
        keyword_type: keyword_type_filter?.map((ktf) => {
          return {
            campaign_id: sc?.campaign_id,
            ad_group_id: ktf?.ad_group_id,
            keyword_type: ktf?.keyword_type,
            id: ktf?.id,
          };
        }),
        keyword: keyword_filter?.map((kf) => {
          return {
            ...kf,
            campaign_id: sc?.campaign_id,
            keyword_id: kf?.keyword_id,
            keyword: kf?.keyword,
          };
        }),
      };
    });

    // Implement the logic to save the changes, e.g., sending data to a server
    console.log("Saved Data:", dataSource);

    const daysArr = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const myJson = daysArr?.map((d) => {
      return dataSource?.map((ds) => {
        return {
          day_name: getDay(d),
          time_value: getTime(ds?.time),
          cell_value: ds?.[d],
        };
      });
    });

    const jsonData = myJson?.flat();
    const finalJson = {
      profile_name: profileName,
      campaign_type: selectedCampaignType?.join(","),
      marketplace_id: selected_marketplace,
      campaign_list: getCampaignList,
      dayparting_configuration: jsonData,
      days_data: Object.fromEntries(days.map((d) => [d, 1])),
      timing_data: Object.fromEntries(hours.map((h) => [h, 1])),
    };
    console?.log(finalJson, "-myJson");

    if (flag === "create" || flag === "clone") {
      SaveDayPartingData("advertising/day-parting", "post", finalJson);
      console.log("create");
    } else {
      SaveDayPartingData(
        `advertising/day-parting/${updateData?.id}`,
        "put",
        finalJson
      );
      console.log("edit");
    }
  };

  const SaveDayPartingData = async (url, method, data) => {
    const response = await MakeApiCall(url, method, data, true);
    if (response?.status) {
      setSaving(false);
      DisplayNotification("success", "Success", response?.message);
      onSuccess();
    } else {
      setSaving(false);
      const errors = Object.values(response?.error ?? {}).flat();
      const message = errors.length > 0 ? errors.join(", ") : response?.message;
      DisplayNotification("error", "Error", message);
    }
  };
  const clearDropDownVal = (type) => {
    if (type === "campaign_type") {
      setAllCampaign([]);
      setSelectedCampaign([]);
      set_ad_group_list([]);
      set_selected_ad_group_list([]);
      set_keyword_type_list([]);
      set_selected_keyword_type_list([]);
      set_keyword_list([]);
      set_selected_keyword_list([]);
    } else if (type === "campaign_list") {
      set_ad_group_list([]);
      set_selected_ad_group_list([]);
      set_keyword_type_list([]);
      set_selected_keyword_type_list([]);
      set_keyword_list([]);
      set_selected_keyword_list([]);
    } else if (type === "ad_group_list") {
      set_ad_group_list([]);
      set_selected_ad_group_list([]);
      set_keyword_type_list([]);
      set_selected_keyword_type_list([]);
      set_keyword_list([]);
      set_selected_keyword_list([]);
    } else if (type === "keyword_type") {
      set_keyword_type_list([]);
      set_selected_keyword_type_list([]);
      set_keyword_list([]);
      set_selected_keyword_list([]);
    } else if (type === "keyword") {
      set_keyword_list([]);
      set_selected_keyword_list([]);
    }
  };

  // const SaveAllHeaderData = () => {
  //   // const selectedCampaign = [
  //   //   {
  //   //     id: "4774",
  //   //     campaign_type: "SPONSORED_PRODUCTS",
  //   //     state: "ENABLED",
  //   //     campaign_id: "54558086562307",
  //   //     campaign_name: "Noni Fruit Capsules - Auto - ESF",
  //   //     label: "Noni Fruit Capsules - Auto - ESF",
  //   //     value: "54558086562307",
  //   //   },
  //   //   {
  //   //     id: "4778",
  //   //     campaign_type: "SPONSORED_PRODUCTS",
  //   //     state: "ENABLED",
  //   //     campaign_id: "88295702029735",
  //   //     campaign_name: "Noni Fruit Capsule - Manual - ESF",
  //   //     label: "Noni Fruit Capsule - Manual - ESF",
  //   //     value: "88295702029735",
  //   //   },
  //   // ];
  //   // const selectedKeyword = [
  //   //   {
  //   //     id: "68",
  //   //     keyword_id: "159689509546570",
  //   //     keyword: "complements",
  //   //     campaign_name: "Noni Fruit Capsules - Auto - ESF",
  //   //     campaign_id: "54558086562307",
  //   //     ad_group_name: "Auto",
  //   //     ad_group_id: "128312851337149",
  //   //     keyword_type: "TARGETING_EXPRESSION_PREDEFINED",
  //   //     label: "complements",
  //   //     value: "159689509546570",
  //   //   },
  //   //   {
  //   //     id: "69",
  //   //     keyword_id: "163044050526796",
  //   //     keyword: "substitutes",
  //   //     campaign_name: "Noni Fruit Capsules - Auto - ESF",
  //   //     campaign_id: "54558086562307",
  //   //     ad_group_name: "Auto",
  //   //     ad_group_id: "128312851337149",
  //   //     keyword_type: "TARGETING_EXPRESSION_PREDEFINED",
  //   //     label: "substitutes",
  //   //     value: "163044050526796",
  //   //   },
  //   //   {
  //   //     id: "73",
  //   //     keyword_id: "80955653345215",
  //   //     keyword: "noni extract",
  //   //     campaign_name: "Noni Fruit Capsule - Manual - ESF",
  //   //     campaign_id: "88295702029735",
  //   //     ad_group_name: "Broad",
  //   //     ad_group_id: "224109219679712",
  //   //     keyword_type: "BROAD",
  //   //     label: "noni extract",
  //   //     value: "80955653345215",
  //   //   },
  //   //   {
  //   //     id: "96",
  //   //     keyword_id: "413089995019072",
  //   //     keyword: "noni pills",
  //   //     campaign_name: "Noni Fruit Capsule - Manual - ESF",
  //   //     campaign_id: "88295702029735",
  //   //     ad_group_name: "Broad",
  //   //     ad_group_id: "224109219679712",
  //   //     keyword_type: "BROAD",
  //   //     label: "noni pills",
  //   //     value: "413089995019072",
  //   //   },
  //   // ];
  //   // const ad_group_list = [
  //   //   {
  //   //     id: "68",
  //   //     keyword_id: "159689509546570",
  //   //     keyword: "complements",
  //   //     campaign_name: "Noni Fruit Capsules - Auto - ESF",
  //   //     campaign_id: "54558086562307",
  //   //     ad_group_name: "Auto",
  //   //     ad_group_id: "128312851337149",
  //   //     keyword_type: "TARGETING_EXPRESSION_PREDEFINED",
  //   //     label: "Auto",
  //   //     value: "128312851337149",
  //   //   },
  //   //   {
  //   //     id: "73",
  //   //     keyword_id: "80955653345215",
  //   //     keyword: "noni extract",
  //   //     campaign_name: "Noni Fruit Capsule - Manual - ESF",
  //   //     campaign_id: "88295702029735",
  //   //     ad_group_name: "Broad",
  //   //     ad_group_id: "224109219679712",
  //   //     keyword_type: "BROAD",
  //   //     label: "Broad",
  //   //     value: "224109219679712",
  //   //   },
  //   //   {
  //   //     id: "104088",
  //   //     keyword_id: "226183635389795",
  //   //     keyword: "noni powder organic",
  //   //     campaign_name: "Noni Fruit Capsule - Manual - ESF",
  //   //     campaign_id: "88295702029735",
  //   //     ad_group_name: "Phrase",
  //   //     ad_group_id: "212846902815535",
  //   //     keyword_type: "PHRASE",
  //   //     label: "Phrase",
  //   //     value: "212846902815535",
  //   //   },
  //   // ];
  //   // const keyword_type_list = [
  //   //   {
  //   //     id: "68",
  //   //     keyword_id: "159689509546570",
  //   //     keyword: "complements",
  //   //     campaign_name: "Noni Fruit Capsules - Auto - ESF",
  //   //     campaign_id: "54558086562307",
  //   //     ad_group_name: "Auto",
  //   //     ad_group_id: "128312851337149",
  //   //     keyword_type: "TARGETING_EXPRESSION_PREDEFINED",
  //   //     label: "TARGETING_EXPRESSION_PREDEFINED",
  //   //     value: "TARGETING_EXPRESSION_PREDEFINED",
  //   //   },
  //   //   {
  //   //     id: "73",
  //   //     keyword_id: "80955653345215",
  //   //     keyword: "noni extract",
  //   //     campaign_name: "Noni Fruit Capsule - Manual - ESF",
  //   //     campaign_id: "88295702029735",
  //   //     ad_group_name: "Broad",
  //   //     ad_group_id: "224109219679712",
  //   //     keyword_type: "BROAD",
  //   //     label: "BROAD",
  //   //     value: "BROAD",
  //   //   },
  //   // ];
  //   console.log(selected_keyword_type_list, "---");
  //   const getCampaignList = selectedCampaign?.map((sc) => {
  //     const ad_group_filter = selected_ad_group_list?.filter(
  //       (ag) => ag.campaign_id === sc.campaign_id
  //     );
  //     const keyword_type_filter = selected_keyword_type_list?.filter(
  //       (kt) => kt.campaign_id === sc.campaign_id
  //     );
  //     const keyword_filter = selected_keyword_list?.filter(
  //       (k) => k.campaign_id === sc.campaign_id
  //     );
  //     return {
  //       campaign_type: sc?.campaign_type,
  //       campaign_name: sc?.campaign_name,
  //       campaign_id: sc?.campaign_id,
  //       marketplace_id: selected_marketplace,
  //       ad_group: ad_group_filter?.map((af) => {
  //         return {
  //           campaign_id: sc?.campaign_id,
  //           ad_group_id: af?.ad_group_id,
  //           ad_group_name: af?.ad_group_name,
  //         };
  //       }),
  //       keyword_type: keyword_type_filter?.map((ktf) => {
  //         return {
  //           campaign_id: sc?.campaign_id,
  //           keyword_type: ktf?.keyword_type,
  //         };
  //       }),
  //       keyword: keyword_filter?.map((kf) => {
  //         return {
  //           ...kf,
  //           campaign_id: sc?.campaign_id,
  //           keyword_id: kf?.keyword_id,
  //           keyword: kf?.keyword,
  //         };
  //       }),
  //     };
  //   });

  //   console.clear();
  //   console.log(getCampaignList, "-getCampaignList");
  // };
  return (
    <>
      <div className="row">
        <div className="col-12">
          <div className="d-flex flex-wrap justify-content-start align-items-center">
            <div className="position-relative me-4" style={{ width: "300px" }}>
              <label className="fw-bold fs-6">Profile Name</label>
              <Input
                style={{ width: "100%" }}
                value={profileName}
                onChange={(e) => {
                  setProfileName(e.target.value);
                }}
                size="large"
                placeholder="Enter Profile Name"
              />
            </div>
            <div className="position-relative" style={{ width: "400px" }}>
              <label className="fw-bold fs-6">Campaign Type</label>
              <Select
                style={{ width: "100%" }}
                size="large"
                placeholder="Select Campaign Type"
                showSearch
                options={[
                  { label: "Sponsored Product", value: "SPONSORED_PRODUCTS" },
                  { label: "Sponsored Display", value: "SPONSORED_DISPLAY" },
                  { label: "Sponsored Brand", value: "SPONSORED_BRANDS" },
                  { label: "Sponsored TV", value: "SPONSORED_TV" },
                ]}
                mode={isAgencyBroadcast ? undefined : "multiple"}
                maxTagCount={isAgencyBroadcast ? undefined : "responsive"}
                value={isAgencyBroadcast
                  ? (Array.isArray(selectedCampaignType) ? selectedCampaignType[0] : selectedCampaignType)
                  : selectedCampaignType}
                onChange={(e) => {
                  if (isAgencyBroadcast) {
                    setSelectedCampaignType([e as string]);
                  } else {
                    setSelectedCampaignType(e);
                    clearDropDownVal("campaign_type");
                    GetAllCampaign(selected_marketplace, e);
                  }
                }}
              />
            </div>
          </div>
        </div>
        {!isAgencyBroadcast && <div className="col-12 mt-5">
          <div className="d-flex justify-content-start align-items-center flex-wrap ">
            {selectedCampaignType && allCampaign?.length > 0 ? (
              <div className="position-relative">
                <label className="fw-bold fs-6">Campaigns</label>
                <div className="d-flex align-items-center">
                  <Select
                    style={{ width: "250px" }}
                    className="mb-2 mt-0"
                    size="large"
                    placeholder="Select Campaigns"
                    mode="multiple"
                    showSearch
                    filterOption={(input, option) =>
                      (option?.label ?? "")
                        .toLowerCase()
                        .includes(input.toLowerCase())
                    }
                    maxTagCount={"responsive"}
                    options={allCampaign?.map((d) => {
                      return {
                        ...d,
                        label: d?.campaign_name,
                        value: d?.campaign_id,
                      };
                    })}
                    value={selectedCampaign?.map((d) => d?.campaign_id)}
                    onChange={(e, _) => {
                      setSelectedCampaign(_);
                      clearDropDownVal("ad_group_list");
                    }}
                  />
                  <div className="mx-2">
                    {nextStepLoading?.ad_group_loading ? (
                      <Spin />
                    ) : (
                      <i
                        onClick={() => {
                          if (selectedCampaign?.length > 0) {
                            const campaignList = selectedCampaign?.map(
                              (d) => d?.campaign_id
                            );
                            clearDropDownVal("ad_group_list");
                            setNextStepLoading({
                              ...nextStepLoading,
                              ad_group_loading: true,
                            });
                            GetAllCampaignListDetails(
                              "ad_group",
                              selectedCampaignType,
                              campaignList
                            );
                          } else {
                            DisplayNotification(
                              "info",
                              "Info",
                              "Please select campaign"
                            );
                          }
                        }}
                        className="ki-outline ki-right cursor-pointer"
                        style={{
                          fontSize: "25px",
                          background: "rgba(40,199,111,0.15)",
                          borderRadius: "5px",
                        }}
                      />
                    )}
                  </div>
                </div>
              </div>
            ) : (
              ""
            )}
            {selectedCampaign?.length > 0 && ad_group_list?.length > 0 ? (
              <div className="position-relative">
                <label className="fw-bold fs-6">Ad Groups</label>
                <div className="d-flex align-items-center">
                  <Select
                    style={{ width: "250px" }}
                    className="mb-2 mt-0"
                    size="large"
                    placeholder="Select Ad Groups"
                    mode="multiple"
                    showSearch
                    filterOption={(input, option) =>
                      (option?.ad_group_name ?? "")
                        .toLowerCase()
                        .includes(input.toLowerCase())
                    }
                    maxTagCount={"responsive"}
                    options={ad_group_list?.map((d) => {
                      return {
                        ...d,
                        label: (
                          <div>
                            {d?.ad_group_name}
                            <div className="text-muted fs-7">
                              Campaign:{d?.campaign_name}
                            </div>
                          </div>
                        ),
                        value: d?.ad_group_id,
                      };
                    })}
                    value={selected_ad_group_list?.map((d) => d?.ad_group_id)}
                    onChange={(e, _) => {
                      // const campaign_id = selectedCampaign?.map(
                      //   (d) => d?.campaign_id
                      // );
                      const newData = _.map(({ label, ...rest }) => rest);
                      set_selected_ad_group_list(newData);
                      clearDropDownVal("keyword_type");
                      // GetAllCampaignListDetails(
                      //   "keyword_type",
                      //   selectedCampaignType,
                      //   campaign_id,
                      //   e
                      // );
                    }}
                  />
                  <div className="mx-2">
                    {nextStepLoading?.keyword_type_loading ? (
                      <Spin />
                    ) : (
                      <i
                        onClick={() => {
                          if (selected_ad_group_list?.length > 0) {
                            const campaign_id = selectedCampaign?.map(
                              (d) => d?.campaign_id
                            );
                            const ad_groupIds = selected_ad_group_list?.map(
                              (d) => d?.ad_group_id
                            );
                            clearDropDownVal("keyword_type");
                            setNextStepLoading({
                              ...nextStepLoading,
                              keyword_type_loading: true,
                            });
                            GetAllCampaignListDetails(
                              "keyword_type",
                              selectedCampaignType,
                              campaign_id,
                              ad_groupIds
                            );
                          } else {
                            DisplayNotification(
                              "info",
                              "Info",
                              "Please select ad group"
                            );
                          }
                        }}
                        className="ki-outline ki-right"
                        style={{
                          fontSize: "25px",
                          background: "rgba(40,199,111,0.15)",
                          borderRadius: "5px",
                        }}
                      />
                    )}
                  </div>
                </div>
              </div>
            ) : (
              ""
            )}
            {selected_ad_group_list?.length > 0 &&
            keyword_type_list?.length > 0 ? (
              <div className="position-relative">
                <label className="fw-bold fs-6">Keyword Type</label>
                <div className="d-flex align-items-center">
                  <Select
                    style={{ width: "250px" }}
                    className="mb-2 mt-0"
                    size="large"
                    placeholder="Select Keyword Type"
                    mode="multiple"
                    showSearch
                    filterOption={(input, option) =>
                      (option?.keyword_type ?? "")
                        .toLowerCase()
                        .includes(input.toLowerCase())
                    }
                    maxTagCount={"responsive"}
                    options={keyword_type_list?.map((d) => {
                      return {
                        ...d,
                        label: (
                          <div>
                            {d?.keyword_type}
                            <div className="text-muted fs-7">
                              Ad Group:{d?.ad_group_name}
                            </div>
                          </div>
                        ),
                        value: d?.id,
                      };
                    })}
                    value={selected_keyword_type_list?.map((d) => d?.id)}
                    onChange={(e, _) => {
                      // const campaign_id = selectedCampaign?.map(
                      //   (d) => d?.campaign_id
                      // );
                      const newData = _.map(({ label, ...rest }) => rest);
                      set_selected_keyword_type_list(newData);
                      clearDropDownVal("keyword");
                      // GetAllCampaignListDetails(
                      //   "keyword",
                      //   selectedCampaignType,
                      //   campaign_id,
                      //   selected_ad_group_list,
                      //   e
                      // );
                    }}
                  />{" "}
                  <div className="mx-2">
                    {nextStepLoading?.keyword_loading ? (
                      <Spin />
                    ) : (
                      <i
                        onClick={() => {
                          if (selected_keyword_type_list?.length > 0) {
                            const campaign_id = selectedCampaign?.map(
                              (d) => d?.campaign_id
                            );
                            const ad_groupIds = selected_ad_group_list?.map(
                              (d) => d?.ad_group_id
                            );
                            const keyword_type_list =
                              selected_keyword_type_list?.map(
                                (d) => d?.keyword_type
                              );

                            clearDropDownVal("keyword");
                            setNextStepLoading({
                              ...nextStepLoading,
                              keyword_loading: true,
                            });
                            GetAllCampaignListDetails(
                              "keyword",
                              selectedCampaignType,
                              campaign_id,
                              ad_groupIds,
                              keyword_type_list
                            );
                          } else {
                            DisplayNotification(
                              "info",
                              "Info",
                              "Please select ad keyword type"
                            );
                          }
                        }}
                        className="ki-outline ki-right"
                        style={{
                          fontSize: "25px",
                          background: "rgba(40,199,111,0.15)",
                          borderRadius: "5px",
                        }}
                      />
                    )}
                  </div>
                </div>
              </div>
            ) : (
              ""
            )}

            {selected_keyword_type_list?.length > 0 &&
            keyword_list?.length > 0 ? (
              <div className="position-relative">
                <label className="fw-bold fs-6">Keywords</label>
                <div className="d-flex align-items-center">
                  <Select
                    style={{ width: "250px" }}
                    className="me-2 mb-2 mt-0"
                    size="large"
                    placeholder="Select Keyword"
                    mode="multiple"
                    showSearch
                    filterOption={(input, option) =>
                      (option?.keyword ?? "")
                        .toLowerCase()
                        .includes(input.toLowerCase())
                    }
                    maxTagCount={"responsive"}
                    options={keyword_list?.map((d) => {
                      return {
                        ...d,
                        label: (
                          <div>
                            {d?.keyword}
                            <div className="text-muted fs-7">
                              Ad Group:{d?.ad_group_name}
                            </div>
                          </div>
                        ),
                        value: d?.keyword_id,
                      };
                    })}
                    value={selected_keyword_list?.map((d) => d?.keyword_id)}
                    onChange={(e, _) => {
                      const newData = _.map(({ label, ...rest }) => rest);
                      set_selected_keyword_list(newData);
                    }}
                  />
                </div>
              </div>
            ) : (
              ""
            )}
            {/* <div className="mx-2">
              <i
                onClick={() => {
                  SaveAllHeaderData();
                }}
                className="ki-outline ki-right"
                style={{
                  fontSize: "25px",
                  background: "#deedde",
                  borderRadius: "5px",
                }}
              />
            </div> */}
          </div>
        </div>}
      </div>
      {/* ── Rule Builder ─────────────────────────────────────────────── */}
      {flag !== "view" && (() => {
        const now        = new Date();
        const todayKey   = (["Sun","Mon","Tue","Wed","Thu","Fri","Sat"] as const)[now.getDay()];
        const curHour    = now.getHours();
        const todaySel   = selectedDays.includes(todayKey);
        const minStart   = todaySel ? curHour : 0;

        const fmtHr = (h: number, m = 0) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
        const fmtCurHr = (h: number) => `${String(h).padStart(2, "0")}:00`;

        return (
          <div
            className="mt-6"
            style={{
              background: "var(--color-surface)",
              border: "1px solid var(--color-border)",
              borderRadius: 10,
              padding: "20px 24px",
            }}
          >
            <div className="fw-bold fs-6 mb-4" style={{ color: "var(--color-text-primary)" }}>
              Configure Schedule
            </div>

            {/* ── Three sections side-by-side, wrap on small screens ── */}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 0, alignItems: "flex-start" }}>

              {/* 1 — Days */}
              <div style={{ flex: "0 0 auto", paddingRight: 24, borderRight: "1px solid var(--color-border)", marginRight: 24, marginBottom: 16 }}>
                <div className="fs-7 fw-semibold mb-2" style={{ color: "var(--color-text-muted)" }}>
                  Select Days
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {([
                    { key: "Mon", label: "Mon" },
                    { key: "Tue", label: "Tue" },
                    { key: "Wed", label: "Wed" },
                    { key: "Thu", label: "Thu" },
                    { key: "Fri", label: "Fri" },
                    { key: "Sat", label: "Sat" },
                    { key: "Sun", label: "Su"  },
                  ] as { key: string; label: string }[]).map(({ key, label }) => {
                    const active = selectedDays.includes(key);
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() =>
                          setSelectedDays((prev) =>
                            active ? prev.filter((d) => d !== key) : [...prev, key]
                          )
                        }
                        style={{
                          padding: "5px 12px",
                          borderRadius: 6,
                          border: active ? "2px solid var(--color-primary)" : "1px solid var(--color-border)",
                          background: active ? "var(--color-primary)" : "transparent",
                          color: active ? "#fff" : "var(--color-text-secondary)",
                          fontWeight: 600,
                          fontSize: 13,
                          cursor: "pointer",
                          transition: "all 0.15s",
                          lineHeight: 1.4,
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2 — Time */}
              <div style={{ flex: "0 0 auto", paddingRight: 24, borderRight: "1px solid var(--color-border)", marginRight: 24, marginBottom: 16 }}>
                <div className="fs-7 fw-semibold mb-2" style={{ color: "var(--color-text-muted)" }}>
                  Time Range <span style={{ fontWeight: 400, fontSize: 11 }}>(24 h)</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
                  {/* Start */}
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <HourStepper
                      value={startHour}
                      min={0}
                      max={singleHour ? 23 : 22}
                      onChange={(h) => {
                        setStartHour(h);
                        if (!singleHour && endHour <= h) setEndHour(Math.min(h + 1, 23));
                      }}
                    />
                    <span style={{ fontSize: 15, fontWeight: 700, color: "var(--color-text-muted)", margin: "0 2px" }}>:</span>
                    <HourStepper value={startMinute} min={0} max={59} onChange={setStartMinute} />
                  </div>
                  {/* End — hidden when singleHour */}
                  {!singleHour && (
                    <>
                      <span style={{ color: "var(--color-text-muted)", fontWeight: 700, fontSize: 18 }}>→</span>
                      <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                        <HourStepper
                          value={endHour}
                          min={startHour + 1}
                          max={23}
                          onChange={(h) => setEndHour(h)}
                        />
                        <span style={{ fontSize: 15, fontWeight: 700, color: "var(--color-text-muted)", margin: "0 2px" }}>:</span>
                        <HourStepper value={endMinute} min={0} max={59} onChange={setEndMinute} />
                      </div>
                    </>
                  )}
                </div>
                {/* Only this hour toggle */}
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <div
                    onClick={() => {
                      const next = !singleHour;
                      setSingleHour(next);
                      if (!next && endHour <= startHour) setEndHour(Math.min(startHour + 1, 23));
                    }}
                    style={{
                      width: 36, height: 20, borderRadius: 10, cursor: "pointer",
                      background: singleHour ? "var(--color-primary)" : "var(--color-border)",
                      position: "relative", transition: "background 0.2s", flexShrink: 0,
                    }}
                  >
                    <div style={{
                      position: "absolute", top: 2,
                      left: singleHour ? 18 : 2,
                      width: 16, height: 16, borderRadius: "50%",
                      background: "#fff", transition: "left 0.2s",
                      boxShadow: "0 1px 3px rgba(0,0,0,0.2)",
                    }} />
                  </div>
                  <span className="fs-7" style={{ color: "var(--color-text-secondary)", userSelect: "none" }}>
                    Only this hour
                  </span>
                </div>
              </div>

              {/* 3 — Bid + Apply */}
              <div style={{ flex: "0 0 auto", marginBottom: 16 }}>
                <div className="fs-7 fw-semibold mb-2" style={{ color: "var(--color-text-muted)" }}>
                  Bid Multiplier
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <InputNumber
                    size="large"
                    step={0.1}
                    min={0}
                    max={10}
                    value={bidValue}
                    onChange={(v) => setBidValue(v ?? 1)}
                    suffix="x"
                    style={{ width: 100 }}
                  />
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={handleApplyRule}
                    disabled={selectedDays.length === 0}
                  >
                    Apply Rule
                  </button>
                </div>
              </div>
            </div>

            {/* ── Warning ───────────────────────────────────────────── */}
            <div
              style={{
                marginTop: 14,
                padding: "8px 14px",
                background: "rgba(234,179,8,0.08)",
                border: "1px solid rgba(234,179,8,0.3)",
                borderRadius: 6,
                fontSize: 12,
                color: "#92400E",
                lineHeight: 1.6,
              }}
            >
              <span style={{ fontWeight: 700 }}>⚠ Schedule note: </span>
              All times are in <strong>24-hour format</strong> (00:00 – 23:00) and this schedule <strong>repeats every week</strong>.
              {singleHour
                ? ` Only the ${fmtHr(startHour, startMinute)} slot will be updated.`
                : ` Slots from ${fmtHr(startHour, startMinute)} to ${fmtHr(endHour, endMinute)} (inclusive) will be updated.`}
              {todaySel && (
                <span>
                  {" "}Today is <strong>{todayKey}</strong>, hours before <strong>{fmtCurHr(curHour)}</strong> are not selectable for today.
                </span>
              )}
            </div>
          </div>
        );
      })()}

      <div className="table-responsive mt-10">
        <style>{`
          .dp-compact .ant-table-cell { padding: 5px 6px !important; }
          .dp-compact .ant-table-thead .ant-table-cell { padding: 6px 6px !important; }
          .dp-compact .ant-table-tbody .ant-table-row { height: 38px; }
        `}</style>
        {!isAgencyBroadcast && selected_marketplace ? (
          <SalesHeatLegend map={heatmap} loading={heatLoading} show={showSales} onToggle={setShowSales} />
        ) : null}
        {loading ? (
          [...Array(5)]?.map((d, i) => {
            return (
              <div className="row my-10" key={i}>
                <div className="col-2">
                  <Skeleton.Button block active />
                </div>
                <div className="col-2">
                  <Skeleton.Button block active />
                </div>
                <div className="col-2">
                  <Skeleton.Button block active />
                </div>
                <div className="col-2">
                  <Skeleton.Button block active />
                </div>
                <div className="col-2">
                  <Skeleton.Button block active />
                </div>
                <div className="col-2">
                  <Skeleton.Button block active />
                </div>
              </div>
            );
          })
        ) : (
          <div className="dp-compact">
            <EsfTable
              pagination={false}
              dataSource={dataSource}
              columns={columns}
              size="small"
            />
          </div>
        )}
      </div>
      <div className="row">
        <div className="col-12">
          <div className="text-end">
            {flag !== "view" && (
              <button
                onClick={() => {
                  if (!profileName || selectedCampaign?.length == 0) {
                    DisplayNotification(
                      "info",
                      "Info",
                      "Please enter profile name and select campaign first"
                    );
                  } else {
                    saveChanges();
                  }
                }}
                className="btn btn-primary mt-10 "
                disabled={saving}
              >
                Save Changes
                {saving && (
                  <span className="spinner-border spinner-border-sm align-middle ms-2" />
                )}
              </button>
            )}
            <button
              className="btn btn-light-danger ms-5 mt-10"
              onClick={() => {
                setFlag("create");
                setUpdateData({});
                setIsOpenDaypartingConfig(false);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </>
  );
};

export default DaypartingConfiguration;
