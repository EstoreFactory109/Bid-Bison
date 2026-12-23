import { FileExcelOutlined } from "@ant-design/icons";
import { Alert, message, Segmented, Select, Tooltip } from "antd";
import dayjs from "dayjs";
import moment from "moment";
import React, { useContext, useEffect, useRef, useState } from "react";
import { MakeApiCall } from "../../../apis/make-api-call";
import { GlobalContext } from "../../../commonContext";
import RangePickerESF, {
  getDataThroughDate,
  loadDataStartDate,
  rangePresets,
  settleRange,
  sharedPresetKey,
} from "../../../component/range-picker";
import {
  ConvertParams,
  DateFormat,
  DisplayNotification,
  GetMarketplaceDropdown,
  getPreferredMarketplaceId,
  GetMarketplaceList,
  safeJsonParse,
} from "../../../config";
import ActiveKeywordModal from "./lib/active-keyword-modal";
import AdvDahboardCard from "./lib/adv-dahboard-card";
import AdvDetailCard from "./lib/adv-detail-card";
import AdvSalesOverviewChart from "./lib/adv-sales-overview-chart";
import PpcAuditButton from "./lib/ppc-audit-button";
import ScheduledReportsButton from "./lib/scheduled-reports-button";
import { isAdminSession } from "../../../core/auth/adminSession";
import { canLoadPageData } from "../../../core/auth/subscriptionAccess";
import AttributionToggle from "../../../component/attribution-toggle";
import { useAttributionWindow } from "../../../core/attribution/attributionWindow";
import CheckReportCard from "../../../component/ai-activity/check-report-card";
import SlowLoadNote from "./lib/slow-load-note";
import { advertisingProfileId } from "../../../utils/profile-id";
const getSelectedProfileId = (contextValue: any): string | undefined =>
  advertisingProfileId(contextValue?.data?.selected_account);

const Dashboard = () => {
  const chartRef = useRef(null);
  const contextValue = useContext(GlobalContext);
  const [matchTypeDataFilters, setMatchTypeDataFilters] = useState([]);
  const [selected_marketplace, set_selected_marketplace] = useState([]);
  const [marketplace_list, set_marketplace_list] = useState([]);
  const [currency_list, set_currency_list] = useState({});
  const [selected_currency_sign, set_selected_currency_sign] = useState("");
  const [advTypeDataFilters, setAdvTypeDataFilters] = useState([]);
  const [targetingCardGraphData, setTargetingCardGraphData] = useState([]);
  const [targetingCardPrevGraphData, setTargetingCardPrevGraphData] = useState(
    []
  );
  const [targetingCardData, setTargetingCardData] = useState([]);
  const [performanceMetricsCardData, setPerformanceMetricsCardData] = useState<Record<string, any>>({});
  const [advDailyTrendData, setAdvDailyTrendData] = useState([]);
  const [apiResAdvDailyTrends, setApiResAdvDailyTrends] = useState({});
  const [chartXAxis, setchartXAxis] = useState([]);
  const [chartSeries, setchartSeries] = useState([]);
  const [prevChartXAxis, setPrevChartXAxis] = useState([]);
  const [prevChartSeries, setPrevChartSeries] = useState([]);
  const [selectedTab, setSelectedTab] = useState("current");

  const [activeCampaignCardData, setActiveCampaignCardData] = useState<Record<string, any>>({});
  const [exportPerformanceTrendGraph, setExportPerformanceTrendGraph] =
    useState([]);
  const [activeKeywordList, setActiveKeywordList] = useState([]);

  // ---------------------------------------------------------------------------------------------------  Storage State

  const [targetingCardLoading, setTargetingCardLoading] = useState(true);
  const [performanceMetricsCardLoading, setPerformanceMetricsCardLoading] =
    useState(true);
  const [
    dailyPerformanceTrendChartLoading,
    setDailyPerformanceTrendChartLoading,
  ] = useState(true);
  const [activeCampaignCardLoading, setActiveCampaignCardLoading] =
    useState(true);
  const [targetingCardGraphLoading, setTargetingCardGraphLoading] =
    useState(true);
  const [isOpenActiveKeywordModal, setIsOpenActiveKeywordModal] =
    useState(false);
  // ---------------------------------------------------------------------------------------------------  Boolean State

  // Tracks the filterKey of the last clicked preset so onChange can save it.
  const lastPresetKeyRef = useRef<string | null>(null);

  const [all_filter, set_all_filters] = useState(() => {
    const latest = dayjs().subtract(1, "d");
    const defaults = {
      match_type: [
        "EXACT",
        "PHRASE",
        "BROAD",
        "TARGETING_EXPRESSION_PREDEFINED",
        "TARGETING_EXPRESSION",
      ],
      matrics: ["roas", "spend", "sales", "acos"],
      advertising_type: ["SP", "SB", "SD", "ST"],
      start_date: latest.subtract(29, "d"),
      end_date: latest,
      prev_start_date: latest.subtract(59, "d"),
      prev_end_date: latest.subtract(30, "d"),
      request_type: "Current",
      marketplace_id: null,
    };
    try {
      const saved = localStorage.getItem("dashboard_date_filter");
      if (!saved) return defaults;
      const p = JSON.parse(saved);

      if (p.type === "preset" && p.key) {
        // Re-compute the preset with today's latestDate so "This month" etc. stay fresh.
        const preset = rangePresets.find((r) => r.filterKey === p.key);
        if (preset) {
          const [start, end] = preset.value as [dayjs.Dayjs, dayjs.Dayjs];
          const diffDays = end.diff(start, "day") + 1;
          const prevEnd   = start.subtract(1, "day");
          const prevStart = prevEnd.subtract(diffDays - 1, "day");
          return { ...defaults, start_date: start, end_date: end, prev_start_date: prevStart, prev_end_date: prevEnd };
        }
      } else if (p.type === "custom" && p.start_date && p.end_date) {
        return {
          ...defaults,
          start_date:      dayjs(p.start_date),
          end_date:        dayjs(p.end_date),
          prev_start_date: dayjs(p.prev_start_date),
          prev_end_date:   dayjs(p.prev_end_date),
        };
      }
    } catch {}
    return defaults;
  });
  // The last day whose reports have landed for every running ad type (`GET advertising/data-range`,
  // shared with the range picker). A range ending later shows a note on the trend chart.
  const [dataThrough, setDataThrough] = useState(getDataThroughDate);
  useEffect(() => {
    let live = true;
    loadDataStartDate().then(() => { if (live) setDataThrough(getDataThroughDate()); });
    return () => { live = false; };
    // Read again (from the picker's 30-minute cache) when the range or account changes.
  }, [contextValue?.data?.selected_account, all_filter?.end_date]);

  // The trend chart stops at the last loaded day: say so when the range runs past it.
  const trendDataNote =
    dataThrough && all_filter?.end_date && dayjs(all_filter.end_date).isAfter(dataThrough, "day")
      ? `Data up to ${dataThrough.format("D MMM")}; later days not loaded yet.`
      : null;
  // The same gap, said on the Performance totals: they cover only the days that have loaded.
  const performanceDataNote =
    trendDataNote && dataThrough
      ? `Data up to ${dataThrough.format("D MMM")}. These totals do not include the days after it.`
      : null;

  // ---------------------------------------------------------------------------------------------------  Static Data State

  useEffect(() => {
    localStorage.setItem("token_type", "");
    const userData = safeJsonParse(localStorage.getItem("user_data"));
    const stripeStatus = userData?.stripe_status;
    const isAllowed = canLoadPageData(stripeStatus);

    if (!isAllowed) {
      // Stop all loaders to render static UI without fetching
      setPerformanceMetricsCardLoading(false);
      setActiveCampaignCardLoading(false);
      setTargetingCardGraphLoading(false);
      setTargetingCardLoading(false);
      setDailyPerformanceTrendChartLoading(false);
      setIsOpenActiveKeywordModal(false);
      return; // Do not call any API on this page
    }
    if (isAllowed) {
      if (contextValue?.data?.user_type == 2) {
        if (localStorage.getItem("sub_user_list")) {
          GetMarketplace();
        } else {
          setPerformanceMetricsCardLoading(false);
          setActiveCampaignCardLoading(false);
          setTargetingCardGraphLoading(false);
          setTargetingCardLoading(false);
          setDailyPerformanceTrendChartLoading(false);
          setIsOpenActiveKeywordModal(false);
          DisplayNotification("error", "Error", "User not found");
        }
      } else {
        GetMarketplace();
      }
    }
  }, [contextValue?.data?.selected_sub_user, (contextValue as any)?.data?.selected_account]);

  const GetMarketplace = async () => {
    setActiveCampaignCardLoading(true);
    setPerformanceMetricsCardLoading(true);
    setTargetingCardLoading(true);
    setTargetingCardGraphLoading(true);
    setDailyPerformanceTrendChartLoading(true);
    setActiveCampaignCardData({});
    setPerformanceMetricsCardData({});
    // The data range is read beside the marketplaces, so the range below ends on the last day
    // whose reports have landed (it was worked out before that was known).
    const [marketplace] = await Promise.all([GetMarketplaceDropdown(), loadDataStartDate()]);
    if (marketplace?.marketplace_list?.length > 0) {
      const marketplace_id = getPreferredMarketplaceId(marketplace.marketplace_list);
      set_marketplace_list(marketplace.marketplace_list);
      set_selected_marketplace(marketplace_id);
      set_currency_list(marketplace.currency_list);
      set_selected_currency_sign(marketplace.currency_list[marketplace_id]);
      // No saved range = the default last 30 days, worked out again like that preset.
      const [start, end] = settleRange([all_filter.start_date, all_filter.end_date], sharedPresetKey("last_30_days"));
      const moved = start !== all_filter.start_date || end !== all_filter.end_date;
      const prevEnd = start.subtract(1, "day");
      const range = moved
        ? { start_date: start, end_date: end, prev_end_date: prevEnd, prev_start_date: prevEnd.subtract(end.diff(start, "day"), "day") }
        : {};
      const filter = { ...all_filter, ...range };
      set_all_filters({ ...filter, marketplace_id });

      const profile_id = getSelectedProfileId(contextValue);
      const apiFilters = {
        ...filter,
        marketplace_id,
        profile_id,
        start_date: filter.start_date.format("YYYY-MM-DD"),
        end_date: filter.end_date.format("YYYY-MM-DD"),
        prev_start_date: filter.prev_start_date.format("YYYY-MM-DD"),
        prev_end_date: filter.prev_end_date.format("YYYY-MM-DD"),
      };

      // Fetch filter dropdowns and all data cards in parallel — no waterfall
      GetAdvFilters();
      GetTargetingCardGraphData(apiFilters);
      GetTargetingCardData(apiFilters);
      GetActiveCampaignCardData(apiFilters);
      GetPerformanceMetricsCardData(apiFilters);
      GetDailyPerformanceTrendGraph(apiFilters);
    } else {
      setTargetingCardLoading(false);
      setPerformanceMetricsCardLoading(false);
      setActiveCampaignCardLoading(false);
      setTargetingCardGraphLoading(false);
      setDailyPerformanceTrendChartLoading(false);
    }
  };

  // Attribution window changed: refetch every card on the current filters.
  const [attributionWindow] = useAttributionWindow();
  const attributionFirstRun = useRef(true);
  useEffect(() => {
    if (attributionFirstRun.current) {
      attributionFirstRun.current = false;
      return;
    }
    const userData = safeJsonParse(localStorage.getItem("user_data"));
    if (!canLoadPageData(userData?.stripe_status)) return;
    if (!selected_marketplace || (Array.isArray(selected_marketplace) && selected_marketplace.length === 0)) return;
    const apiFilters = {
      ...all_filter,
      marketplace_id: selected_marketplace,
      profile_id: getSelectedProfileId(contextValue),
      start_date: dayjs(all_filter.start_date).format("YYYY-MM-DD"),
      end_date: dayjs(all_filter.end_date).format("YYYY-MM-DD"),
      prev_start_date: dayjs(all_filter.prev_start_date).format("YYYY-MM-DD"),
      prev_end_date: dayjs(all_filter.prev_end_date).format("YYYY-MM-DD"),
    };
    setTargetingCardGraphLoading(true);
    GetTargetingCardGraphData(apiFilters);
    setPerformanceMetricsCardLoading(true);
    GetPerformanceMetricsCardData(apiFilters);
    setActiveCampaignCardLoading(true);
    GetActiveCampaignCardData(apiFilters);
    setTargetingCardLoading(true);
    GetTargetingCardData(apiFilters);
    setDailyPerformanceTrendChartLoading(true);
    GetDailyPerformanceTrendGraph(apiFilters);
  }, [attributionWindow]);

  const GetAdvFilters = async () => {
    const response = await MakeApiCall(
      `advertising/dashboard/filters`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      const matchTypeEntries = Object.entries(
        response?.data?.match_type_data || {}
      );
      const advTypeEntries = Object.entries(
        response?.data?.advertising_type_data || {}
      );
      const metricsEntries = Object.entries(
        response?.data?.metrics_data || {}
      );

      setMatchTypeDataFilters(
        matchTypeEntries.map(([val, label]) => ({ label, value: val }))
      );
      setAdvTypeDataFilters(
        advTypeEntries.map(([val, label]) => ({ label, value: val }))
      );
      setAdvDailyTrendData(
        metricsEntries.map(([val, label]) => ({ label, value: val }))
      );
      setApiResAdvDailyTrends(
        metricsEntries.reduce(
          (acc, [key, val]) => ({ ...acc, [val as string]: key }),
          {}
        )
      );
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };
  const GetTargetingCardGraphData = async (filters) => {
    const response = await MakeApiCall(
      `advertising/dashboard/cards${ConvertParams(filters)}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      setTargetingCardGraphData(response?.data?.all_ads_performance_data);
      setTargetingCardPrevGraphData(
        response?.data?.all_prev_ads_performance_data
      );
      setTargetingCardGraphLoading(false);
    } else {
      setTargetingCardGraphData({});
      setTargetingCardGraphLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };
  const GetTargetingCardData = async (filters) => {
    const response = await MakeApiCall(
      `advertising/dashboard/targeting${ConvertParams(filters)}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      setTargetingCardLoading(false);
      setTargetingCardData(response?.data?.targeting_data);
    } else {
      setTargetingCardLoading(false);
      setTargetingCardData([]);
      DisplayNotification("error", "Error", response?.message);
    }
  };
  const GetActiveCampaignCardData = async (filters) => {
    const response = await MakeApiCall(
      `advertising/dashboard/active-campaigns${ConvertParams(filters)}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      setActiveCampaignCardLoading(false);
      setActiveCampaignCardData(response?.data ?? {});
    } else {
      setActiveCampaignCardLoading(false);
      setActiveCampaignCardData({});
      DisplayNotification("error", "Error", response?.message);
    }
  };
  const GetPerformanceMetricsCardData = async (filters) => {
    const response = await MakeApiCall(
      `advertising/dashboard/performance-metrics${ConvertParams(filters)}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      setPerformanceMetricsCardLoading(false);
      setPerformanceMetricsCardData(response?.data ?? {});
    } else {
      setPerformanceMetricsCardLoading(false);
      setPerformanceMetricsCardData({});
      DisplayNotification("error", "Error", response?.message);
    }
  };
  const GetDailyPerformanceTrendGraph = async (filters) => {
    const response = await MakeApiCall(
      `advertising/dashboard/daily-trend${ConvertParams(filters)}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      const OriginalData = (response?.data?.data?.advertising_all_data ?? []).slice().sort((a, b) => new Date(a?.report_date).getTime() - new Date(b?.report_date).getTime());
      const chartxAxis = OriginalData?.map((d) => new Date(d?.report_date).toLocaleDateString("en-US", { month: "short", day: "2-digit", timeZone: "UTC" }));

      const PrevData = (response?.data?.data?.advertising_all_prev_data ?? []).slice().sort((a, b) => new Date(a?.report_date).getTime() - new Date(b?.report_date).getTime());
      const chartPrevxAxis = PrevData?.map((d) => new Date(d?.report_date).toLocaleDateString("en-US", { month: "short", day: "2-digit", timeZone: "UTC" }));

      const seriesData = filters?.matrics?.map((a, j) => {
        const seriesName =
          a === "acos"
            ? "ACoS"
            : a === "clicks"
            ? "Clicks"
            : a === "cpc"
            ? "CPC"
            : a === "ctr"
            ? "CTR"
            : a === "cvr"
            ? "CVR"
            : a === "impressions"
            ? "Impressions"
            : a === "roas"
            ? "RoAS"
            : a === "sales"
            ? "Total Sales"
            : a === "spend"
            ? "Spend"
            : a === "unit_ordered"
            ? "Orders"
            : a === "spc"
            ? "SPC"
            : "";
        const localData = OriginalData?.map((d, i) => {
          return parseFloat(d[a]);
        });
        return { name: seriesName, data: localData };
      });

      const prevSeriesData = filters?.matrics?.map((a, j) => {
        const seriesName =
          a === "acos"
            ? "ACoS"
            : a === "clicks"
            ? "Clicks"
            : a === "cpc"
            ? "CPC"
            : a === "ctr"
            ? "CTR"
            : a === "cvr"
            ? "CVR"
            : a === "impressions"
            ? "Impressions"
            : a === "roas"
            ? "RoAS"
            : a === "sales"
            ? "Total Sales"
            : a === "spend"
            ? "Spend"
            : a === "unit_ordered"
            ? "Orders"
            : "";
        const localData = PrevData?.map((d, i) => {
          return parseFloat(d[a]);
        });
        return { name: seriesName, data: localData };
      });
      setDailyPerformanceTrendChartLoading(false);
      setchartSeries(seriesData);
      setchartXAxis(chartxAxis);

      setPrevChartSeries(prevSeriesData);
      setPrevChartXAxis(chartPrevxAxis);

      setExportPerformanceTrendGraph(response?.data?.data);
    } else {
      setDailyPerformanceTrendChartLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };
  const GetActiveKeywordList = async (filters) => {
    const response = await MakeApiCall(
      `advertising/dashboard/active-keywords${ConvertParams(filters)}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      message.destroy();
      if (response?.data?.data?.length !== 0) {
        setIsOpenActiveKeywordModal(true);
        setActiveKeywordList(response?.data?.data);
      } else {
        DisplayNotification("error", "Error", " No data found");
      }
    } else {
      message.destroy();
      DisplayNotification("error", "Error", response?.message);
    }
  };
  const boxStyle = {
    borderRadius: "12px",
    border: "1px dashed var(--color-border)",
    backgroundColor: "var(--color-app-bg)",
  };

  const downloadCsv = (rows: Record<string, unknown>[], filename: string) => {
    if (!rows?.length) { message.warning("No data to export."); return; }
    const headers = Object.keys(rows[0]);
    const lines = [
      headers.join(","),
      ...rows.map((r) =>
        headers.map((h) => {
          const v = r[h] ?? "";
          const s = String(v);
          return s.includes(",") || s.includes('"') || s.includes("\n")
            ? `"${s.replace(/"/g, '""')}"` : s;
        }).join(",")
      ),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `${filename}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  function getPreviousDateRange(startDateStr, endDateStr) {
    const startDate = new Date(startDateStr);
    const endDate = new Date(endDateStr);

    // Calculate number of days (inclusive)
    const diffDays =
      Math.floor((endDate - startDate) / (1000 * 60 * 60 * 24)) + 1;

    // New end date = 1 day before original start date
    const newEndDate = new Date(startDate);
    newEndDate.setDate(newEndDate.getDate() - 1);

    // New start date = newEndDate - (diffDays - 1)
    const newStartDate = new Date(newEndDate);
    newStartDate.setDate(newEndDate.getDate() - (diffDays - 1));

    // Format as YYYY-MM-DD
    const format = (date) => date.toISOString().split("T")[0];

    return {
      newStartDate: newStartDate,
      newEndDate: newEndDate,
    };
  }

  function getNextDateRange(prevStartDateStr, prevEndDateStr) {
    const prevStart = new Date(prevStartDateStr);
    const prevEnd = new Date(prevEndDateStr);

    // Calculate day count (inclusive)
    const dayCount =
      Math.floor((prevEnd - prevStart) / (1000 * 60 * 60 * 24)) + 1;

    // Set next start = day after previous end
    const nextStart = new Date(prevEnd);
    nextStart.setDate(nextStart.getDate() + 2);

    // Set next end = next start + (dayCount - 1)
    const nextEnd = new Date(nextStart);
    nextEnd.setDate(nextEnd.getDate() + (dayCount - 1));

    // Format YYYY-MM-DD
    const format = (date) => date.toISOString().split("T")[0];

    return {
      nextStartDate: format(nextStart),
      nextEndDate: format(nextEnd),
    };
  }

  return (
    <div
      className="container-fluid fadeInLeftAllPage"
      id="kt_content_container"
    >
      <CheckReportCard marketplaceId={all_filter?.marketplace_id} />
      <SlowLoadNote
        panels={[
          activeCampaignCardLoading,
          performanceMetricsCardLoading,
          dailyPerformanceTrendChartLoading,
          targetingCardLoading,
          targetingCardGraphLoading,
        ]}
      />
      <div className="row gy-5 g-xl-5 mb-5 px-0 mx-0">
        <div className="col-xxl-12 px-0 mx-0">
          <div
            className="card"
            style={{ background: "var(--color-surface)", border: "1px dashed var(--color-border)" }}
          >
            <div className="card-header border-0 d-flex py-5 align-items-center">
              <div className="d-flex flex-wrap gap-4 align-items-end">
                <div className="position-relative" style={{ display: 'none' }}>
                  <label className="fw-bold">Previous Date</label>
                  <RangePickerESF
                    className="ant_common_input"
                    id="ivcsr_date_picker"
                    size="large"
                    allowClear={false}
                    style={{ width: "250px" }}
                    format={DateFormat}
                    value={[
                      all_filter?.prev_start_date,
                      all_filter?.prev_end_date,
                    ]}
                    getPopupContainer={(triggerNode) => triggerNode.parentNode}
                    onChange={(e) => {
                      const next_start_date = dayjs(
                        getNextDateRange(e?.[0]?.$d, e?.[1]?.$d)?.nextStartDate
                      );
                      const next_end_date = dayjs(
                        getNextDateRange(e?.[0]?.$d, e?.[1]?.$d)?.nextEndDate
                      );
                      const filters_ = all_filter;
                      filters_.prev_start_date = e?.[0];
                      filters_.prev_end_date = e?.[1];
                      filters_.start_date = next_start_date;
                      filters_.end_date = next_end_date;
                      set_all_filters({ ...filters_ });
                      try {
                        localStorage.setItem("dashboard_date_filter", JSON.stringify({
                          type: "custom",
                          start_date:      dayjs(next_start_date).format("YYYY-MM-DD"),
                          end_date:        dayjs(next_end_date).format("YYYY-MM-DD"),
                          prev_start_date: dayjs(e?.[0]).format("YYYY-MM-DD"),
                          prev_end_date:   dayjs(e?.[1]).format("YYYY-MM-DD"),
                        }));
                      } catch {}

                      const GraphCardpAiObj = {
                        ...all_filter,
                        marketplace_id: selected_marketplace,
                        profile_id: getSelectedProfileId(contextValue),
                        start_date: dayjs(next_start_date).format("YYYY-MM-DD"),
                        end_date: dayjs(next_end_date).format("YYYY-MM-DD"),
                        prev_start_date: dayjs(e?.[0]?.$d).format("YYYY-MM-DD"),
                        prev_end_date: dayjs(e?.[1]?.$d).format("YYYY-MM-DD"),
                      };

                      setTargetingCardGraphLoading(true);
                      GetTargetingCardGraphData(GraphCardpAiObj);

                      setPerformanceMetricsCardLoading(true);
                      GetPerformanceMetricsCardData(GraphCardpAiObj);

                      setActiveCampaignCardLoading(true);
                      GetActiveCampaignCardData(GraphCardpAiObj);

                      setTargetingCardLoading(true);
                      GetTargetingCardData(GraphCardpAiObj);

                      setDailyPerformanceTrendChartLoading(true);
                      GetDailyPerformanceTrendGraph(GraphCardpAiObj);
                    }}
                  />
                </div>
                <div className="d-flex align-items-center" style={{ minHeight: 40 }}>
                  <AttributionToggle />
                </div>
                <div className="position-relative">
                  {" "}
                  <label className="fw-bold">Current Date</label>
                  <RangePickerESF
                    className="ant_common_input"
                    id="ivcsr_date_picker"
                    size="large"
                    allowClear={false}
                    style={{ width: "250px" }}
                    format={DateFormat}
                    value={[all_filter?.start_date, all_filter?.end_date]}
                    getPopupContainer={(triggerNode) => triggerNode.parentNode}
                    onPresetSelect={(key: string) => { lastPresetKeyRef.current = key; }}
                    onChange={(e) => {
                      const prev_start_date = dayjs(
                        getPreviousDateRange(e?.[0]?.$d, e?.[1]?.$d)
                          ?.newStartDate
                      );
                      const prev_end_date = dayjs(
                        getPreviousDateRange(e?.[0]?.$d, e?.[1]?.$d)?.newEndDate
                      );
                      const filters_ = all_filter;
                      filters_.start_date = e?.[0];
                      filters_.end_date = e?.[1];
                      filters_.prev_start_date = prev_start_date;
                      filters_.prev_end_date = prev_end_date;
                      set_all_filters({ ...filters_ });
                      try {
                        const presetKey = lastPresetKeyRef.current;
                        lastPresetKeyRef.current = null;
                        if (presetKey) {
                          localStorage.setItem("dashboard_date_filter", JSON.stringify({ type: "preset", key: presetKey }));
                        } else {
                          localStorage.setItem("dashboard_date_filter", JSON.stringify({
                            type: "custom",
                            start_date:      dayjs(e?.[0]).format("YYYY-MM-DD"),
                            end_date:        dayjs(e?.[1]).format("YYYY-MM-DD"),
                            prev_start_date: dayjs(prev_start_date).format("YYYY-MM-DD"),
                            prev_end_date:   dayjs(prev_end_date).format("YYYY-MM-DD"),
                          }));
                        }
                      } catch {}

                      const GraphCardpAiObj = {
                        ...all_filter,
                        marketplace_id: selected_marketplace,
                        profile_id: getSelectedProfileId(contextValue),
                        start_date: dayjs(e?.[0]?.$d).format("YYYY-MM-DD"),
                        end_date: dayjs(e?.[1]?.$d).format("YYYY-MM-DD"),
                        prev_start_date:
                          dayjs(prev_start_date).format("YYYY-MM-DD"),
                        prev_end_date:
                          dayjs(prev_end_date).format("YYYY-MM-DD"),
                      };

                      setTargetingCardGraphLoading(true);
                      GetTargetingCardGraphData(GraphCardpAiObj);

                      setPerformanceMetricsCardLoading(true);
                      GetPerformanceMetricsCardData(GraphCardpAiObj);

                      setActiveCampaignCardLoading(true);
                      GetActiveCampaignCardData(GraphCardpAiObj);

                      setTargetingCardLoading(true);
                      GetTargetingCardData(GraphCardpAiObj);

                      setDailyPerformanceTrendChartLoading(true);
                      GetDailyPerformanceTrendGraph(GraphCardpAiObj);
                    }}
                  />
                </div>
                <div className="position-relative w-250px">
                  {" "}
                  <label className="fw-bold">Marketplace</label>
                  <Select
                    className="w-100"
                    size="large"
                    placeholder="Select Marketplace"
                    options={GetMarketplaceList(marketplace_list)}
                    value={selected_marketplace}
                    open={false}
                    suffixIcon={null}
                    style={{ pointerEvents: 'none' }}
                  />
                </div>
                {/* PPC audit downloads for everyone; scheduled reports stay staff only while tested. */}
                <div className="d-flex align-items-center" style={{ minHeight: 40 }}>
                  <PpcAuditButton
                    marketplaceId={all_filter?.marketplace_id}
                    startDate={all_filter?.start_date ? dayjs(all_filter.start_date).format("YYYY-MM-DD") : undefined}
                    endDate={all_filter?.end_date ? dayjs(all_filter.end_date).format("YYYY-MM-DD") : undefined}
                  />
                  <span className="ms-2">
                    <PpcAuditButton
                      format="deck"
                      marketplaceId={all_filter?.marketplace_id}
                      startDate={all_filter?.start_date ? dayjs(all_filter.start_date).format("YYYY-MM-DD") : undefined}
                      endDate={all_filter?.end_date ? dayjs(all_filter.end_date).format("YYYY-MM-DD") : undefined}
                    />
                  </span>
                  {isAdminSession() && <span className="ms-2">
                    <ScheduledReportsButton marketplaceId={all_filter?.marketplace_id} />
                  </span>}
                </div>
                <div className="position-relative w-250px">
                  {" "}
                  <label className="fw-bold">Match Type</label>
                  <Select
                    className="w-100"
                    size="large"
                    placeholder="Select"
                    mode="multiple"
                    onChange={(e) => {
                      if (e?.length === 0) {
                        set_all_filters({
                          ...all_filter,
                          match_type: [
                            "EXACT",
                            "PHRASE",
                            "BROAD",
                            "TARGETING_EXPRESSION_PREDEFINED",
                            "TARGETING_EXPRESSION",
                          ],
                        });
                      } else {
                        set_all_filters({
                          ...all_filter,
                          match_type: e,
                        });
                      }
                      const GraphCardpAiObj = {
                        ...all_filter,
                        match_type: e,
                        profile_id: getSelectedProfileId(contextValue),
                        start_date: moment(all_filter?.start_date?.$d).format(
                          "YYYY-MM-DD"
                        ),
                        end_date: moment(all_filter?.end_date?.$d).format(
                          "YYYY-MM-DD"
                        ),
                        prev_start_date: moment(
                          all_filter?.prev_start_date?.$d
                        ).format("YYYY-MM-DD"),
                        prev_end_date: moment(
                          all_filter?.prev_end_date?.$d
                        ).format("YYYY-MM-DD"),
                      };

                      setTargetingCardGraphLoading(true);
                      GetTargetingCardGraphData(GraphCardpAiObj);
                    }}
                    maxTagCount={"responsive"}
                    value={all_filter?.match_type}
                    options={matchTypeDataFilters?.map((d) => {
                      return { label: d?.label, value: d?.value };
                    })}
                  />
                </div>
                <div className="position-relative" style={{ width: "320px" }}>
                  <label className="fw-bold">Campaign Type</label>
                  <Select
                    className="w-100"
                    size="large"
                    placeholder="Select"
                    mode="multiple"
                    onChange={(e) => {
                      let selectedOpt = e;
                      if (e?.length == 0) {
                        selectedOpt = "SP";
                      }
                      set_all_filters({
                        ...all_filter,
                        advertising_type: selectedOpt,
                      });
                      const GraphCardpAiObj = {
                        ...all_filter,
                        advertising_type: selectedOpt,
                        profile_id: getSelectedProfileId(contextValue),
                        start_date: moment(all_filter?.start_date?.$d).format(
                          "YYYY-MM-DD"
                        ),
                        end_date: moment(all_filter?.end_date?.$d).format(
                          "YYYY-MM-DD"
                        ),
                        prev_start_date: moment(
                          all_filter?.prev_start_date?.$d
                        ).format("YYYY-MM-DD"),
                        prev_end_date: moment(
                          all_filter?.prev_end_date?.$d
                        ).format("YYYY-MM-DD"),
                      };

                      setTargetingCardGraphLoading(true);
                      GetTargetingCardGraphData(GraphCardpAiObj);

                      setPerformanceMetricsCardLoading(true);
                      GetPerformanceMetricsCardData(GraphCardpAiObj);

                      setActiveCampaignCardLoading(true);
                      GetActiveCampaignCardData(GraphCardpAiObj);

                      setTargetingCardLoading(true);
                      GetTargetingCardData(GraphCardpAiObj);

                      setDailyPerformanceTrendChartLoading(true);
                      GetDailyPerformanceTrendGraph(GraphCardpAiObj);

                      // const subDashboardApiObj = {
                      //   marketplace_id: selected_marketplace,
                      //   request_type: "Current",
                      //   advertising_type: e,
                      //   start_date: moment(filters?.start_date?.$d).format(
                      //     "YYYY-MM-DD"
                      //   ),
                      //   end_date: moment(filters?.end_date?.$d).format(
                      //     "YYYY-MM-DD"
                      //   ),
                      // };
                      // setDashboardSubCardLoading(true);
                      // setActiveCampaignCardLoading(true);
                      // setTargetingCardLoading(true);

                      // GetAdvDashboardSubCardData(subDashboardApiObj);
                      // GetActiveCampaignSubCardData(subDashboardApiObj);
                      // GetTargetingCardData(subDashboardApiObj);

                      // const dailyTrendObj = {
                      //   marketplace_id: selected_marketplace,
                      //   request_type: "Current",
                      //   advertising_type: e,
                      //   matrics: matrics,
                      //   start_date: moment(filters?.start_date?.$d).format(
                      //     "YYYY-MM-DD"
                      //   ),
                      //   end_date: moment(filters?.end_date?.$d).format(
                      //     "YYYY-MM-DD"
                      //   ),
                      // };
                      // setDailyPerformanceTrendChartLoading(true);
                      // GetDailyPerformanceTrend(dailyTrendObj);
                    }}
                    maxTagCount={1}
                    maxTagPlaceholder={(omitted) => `+${omitted.length} more`}
                    value={all_filter?.advertising_type}
                    options={advTypeDataFilters?.map((d) => {
                      return { label: d?.label, value: d?.value };
                    })}
                  />
                </div>
                <div className="position-relative" style={{ display: 'none' }}>
                  <Segmented
                    value={selectedTab}
                    onChange={setSelectedTab}
                    options={[
                      { value: "current", label: "Current" },
                      { value: "previous", label: "Previous" },
                    ]}
                    className="me-5 fs-7"
                    size="large"
                  />
                </div>
              </div>
              <div className="card-toolbar">
                {/* <span
                  className="btn  fs-7 btn-primary fw-bold"
                  onClick={() => {}}
                >
                  Add New Rule
                </span> */}
              </div>
            </div>
          </div>
        </div>
      </div>
      {(() => {
        const allLoaded = !targetingCardLoading && !performanceMetricsCardLoading && !activeCampaignCardLoading && !targetingCardGraphLoading && !dailyPerformanceTrendChartLoading;
        const dashboardEmpty = allLoaded && (!chartXAxis?.length);
        if (!dashboardEmpty) return null;
        return (
          <Alert
            type="info"
            showIcon
            message="No advertising data available for the selected profile and date range."
            description="Report data is still being processed. Please check back later or try a different profile. 
            Data sync can take 4–24 hours."
            style={{ marginBottom: 16 }}
          />
        );
      })()}
      <div>
        <div className="row gy-5 g-xl-5 px-0 mx-0">
          {selectedTab === "current" ? (
            <div className="col-xxl-12 px-0 mx-0 ">
              {" "}
              <AdvSalesOverviewChart
                selectedTab={selectedTab}
                setSelectedTab={setSelectedTab}
                currency_sign={selected_currency_sign}
                apiResAdvDailyTrends={apiResAdvDailyTrends}
                selectedFilter={all_filter?.matrics}
                setSelectedFilter={(filter) => {
                  set_all_filters({
                    ...all_filter,
                    matrics: filter,
                  });
                }}
                chartSeries={chartSeries}
                chartXAxis={chartXAxis}
                dataNote={trendDataNote}
                advDailyTrendData={advDailyTrendData}
                dailyPerformanceTrendChartLoading={
                  dailyPerformanceTrendChartLoading
                }
                setDailyPerformanceTrendChartLoading={
                  setDailyPerformanceTrendChartLoading
                }
                exportPerformanceTrendGraph={
                  exportPerformanceTrendGraph?.advertising_all_data
                }
                onChangeMatricsFilter={(e) => {
                  setchartSeries([]);
                  setchartXAxis([]);
                  const GraphCardpAiObj = {
                    ...all_filter,
                    matrics: e,
                    marketplace_id: selected_marketplace,
                    profile_id: getSelectedProfileId(contextValue),
                    start_date: moment(all_filter?.start_date?.$d).format(
                      "YYYY-MM-DD"
                    ),
                    end_date: moment(all_filter?.end_date?.$d).format(
                      "YYYY-MM-DD"
                    ),
                    prev_start_date: moment(
                      all_filter?.prev_start_date?.$d
                    ).format("YYYY-MM-DD"),
                    prev_end_date: moment(all_filter?.prev_end_date?.$d).format(
                      "YYYY-MM-DD"
                    ),
                  };

                  setDailyPerformanceTrendChartLoading(true);
                  GetDailyPerformanceTrendGraph(GraphCardpAiObj);
                }}
              />
            </div>
          ) : (
            <div className="col-xxl-12 px-0 mx-0">
              <AdvSalesOverviewChart
                selectedTab={selectedTab}
                setSelectedTab={setSelectedTab}
                currency_sign={selected_currency_sign}
                apiResAdvDailyTrends={apiResAdvDailyTrends}
                selectedFilter={all_filter?.matrics}
                setSelectedFilter={(filter) => {
                  set_all_filters({
                    ...all_filter,
                    matrics: filter,
                  });
                }}
                chartSeries={prevChartSeries}
                chartXAxis={prevChartXAxis}
                advDailyTrendData={advDailyTrendData}
                dailyPerformanceTrendChartLoading={
                  dailyPerformanceTrendChartLoading
                }
                setDailyPerformanceTrendChartLoading={
                  setDailyPerformanceTrendChartLoading
                }
                exportPerformanceTrendGraph={
                  exportPerformanceTrendGraph?.advertising_all_prev_data
                }
                onChangeMatricsFilter={(e) => {
                  setchartSeries([]);
                  setchartXAxis([]);
                  const GraphCardpAiObj = {
                    ...all_filter,
                    matrics: e,
                    marketplace_id: selected_marketplace,
                    profile_id: getSelectedProfileId(contextValue),
                    start_date: moment(all_filter?.start_date?.$d).format(
                      "YYYY-MM-DD"
                    ),
                    end_date: moment(all_filter?.end_date?.$d).format(
                      "YYYY-MM-DD"
                    ),
                    prev_start_date: moment(
                      all_filter?.prev_start_date?.$d
                    ).format("YYYY-MM-DD"),
                    prev_end_date: moment(all_filter?.prev_end_date?.$d).format(
                      "YYYY-MM-DD"
                    ),
                  };

                  setDailyPerformanceTrendChartLoading(true);
                  GetDailyPerformanceTrendGraph(GraphCardpAiObj);
                }}
              />
            </div>
          )}
        </div>
        <div className="row gy-5 g-xl-5 px-0 mx-0">
          <div className="col-xxl-12 px-0 mx-0">
            <div className="card card-xxl-stretch mb-5 mb-xl-5">
              <div className="card-header pt-5 border-bottom-0">
                <label className="card-title align-items-start flex-column">
                  <span className="fw-bold text-gray-900 fs-2">Targeting</span>
                </label>

                <div className="card-toolbar">
                  <span
                    className="d-flex align-items-center cursor-pointer me-5"
                    onClick={() => {
                      const td = targetingCardData as any;
                      const rows = ["Keyword", "PAT", "Auto"].flatMap((type) =>
                        ["Active", "InActive"].map((status) => ({
                          Type: type,
                          Status: status,
                          Current: td?.[type]?.[status]?.current ?? 0,
                          Previous: td?.[type]?.[status]?.prev ?? 0,
                          Change: td?.[type]?.[status]?.change ?? 0,
                          "Change %": td?.[type]?.[status]?.change_percentage ?? 0,
                        }))
                      );
                      downloadCsv(rows, "targeting_summary");
                    }}
                  >
                    <Tooltip title="Download CSV" placement="bottom">
                      <FileExcelOutlined className="fs-1" style={{ color: "#4caf50" }} />
                    </Tooltip>
                  </span>
                </div>
              </div>

              <div className="card-body py-3">
                <AdvDahboardCard
                  selectedTab={selectedTab}
                  currency_sign={selected_currency_sign}
                  targetingCardGraphData={targetingCardGraphData}
                  targetingCardPrevGraphData={targetingCardPrevGraphData}
                  targetingCardGraphLoading={targetingCardGraphLoading}
                  targetingCardLoading={targetingCardLoading}
                  targetingCardData={targetingCardData}
                  chartRef={chartRef}
                  GetActiveKeywords={() => {
                    const filterObj = {
                      ...all_filter,
                      marketplace_id: selected_marketplace,
                      profile_id: getSelectedProfileId(contextValue),
                      start_date: moment(all_filter?.start_date?.$d).format(
                        "YYYY-MM-DD"
                      ),
                      end_date: moment(all_filter?.start_date?.$d).format(
                        "YYYY-MM-DD"
                      ),
                      prev_start_date: moment(
                        all_filter?.prev_start_date?.$d
                      ).format("YYYY-MM-DD"),
                      prev_end_date: moment(
                        all_filter?.prev_end_date?.$d
                      ).format("YYYY-MM-DD"),
                    };
                    GetActiveKeywordList(filterObj);
                  }}
                  start_date={moment(all_filter?.start_date?.$d).format(
                    "MMM DD, YYYY"
                  )}
                  end_date={moment(all_filter?.end_date?.$d).format(
                    "MMM DD, YYYY"
                  )}
                />
              </div>
            </div>
          </div>
        </div>
        <div
          className="separator separator-dashed my-1"
          style={{ borderColor: "#333" }}
        />
        <div className="row gy-5 g-xl-5 px-0 mx-0">
          <div className="col-xxl-12 px-0 mx-0">
            <div className="card card-xxl-stretch mb-5 mb-xl-5 mt-5">
              <div className="card-header pt-5 border-bottom-0">
                <label className="card-title align-items-start flex-column">
                  <span className="fw-bold fs-2">Campaign</span>
                </label>

                <div className="card-toolbar">
                  <span
                    className="d-flex align-items-center cursor-pointer me-5"
                    onClick={() => {
                      const cd = activeCampaignCardData as any;
                      const rows = ["SP", "SB", "SD", "ST"].map((type) => ({
                        "Ad Type": type,
                        "Current Count": cd?.[type]?.current_count ?? 0,
                        "Previous Count": cd?.[type]?.prev_count ?? 0,
                        Change: cd?.[type]?.change ?? 0,
                        "Change %": cd?.[type]?.change_percentage ?? 0,
                      }));
                      downloadCsv(rows, "campaign_summary");
                    }}
                  >
                    <Tooltip title="Download CSV" placement="bottom">
                      <FileExcelOutlined className="fs-1" style={{ color: "#4caf50" }} />
                    </Tooltip>
                  </span>
                </div>
              </div>

              <div className="card-body py-3">
                <div className="row mb-5">
                  <AdvDetailCard
                    currency_sign={selected_currency_sign}
                    activeCampaignCardData={activeCampaignCardData}
                    activeCampaignCardLoading={activeCampaignCardLoading}
                    performanceMetricsCardData={performanceMetricsCardData}
                    performanceMetricsCardLoading={
                      performanceMetricsCardLoading
                    }
                    boxStyle={boxStyle}
                    dataNote={performanceDataNote}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>

        {isOpenActiveKeywordModal && (
          <ActiveKeywordModal
            currency_sign={selected_currency_sign}
            show={isOpenActiveKeywordModal}
            onHide={() => setIsOpenActiveKeywordModal(false)}
            activeKeywordList={activeKeywordList}
          />
        )}
      </div>
    </div>
  );
};

export default Dashboard;
