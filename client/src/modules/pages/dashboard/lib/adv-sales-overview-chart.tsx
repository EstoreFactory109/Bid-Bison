import { FileExcelOutlined, FilePdfOutlined } from "@ant-design/icons";
import { savePDF } from "@progress/kendo-react-pdf";
import { Segmented, Select, Skeleton, Tooltip, message } from "antd";
import Highcharts from "highcharts";
import React, { useEffect, useRef } from "react";
import writeXlsxFile from "write-excel-file";
import NoData from "../../../../component/no-data";
import { useTheme } from "../../../../app/theme/ThemeContext";

export default function (props) {
  const {
    currency_sign,
    apiResAdvDailyTrends,
    selectedFilter,
    setSelectedFilter,
    chartSeries,
    chartXAxis,
    advDailyTrendData,
    onChangeMatricsFilter,
    dailyPerformanceTrendChartLoading,
    setDailyPerformanceTrendChartLoading,
    exportPerformanceTrendGraph,
  } = props;
  const { mode } = useTheme();
  const chartBg    = mode === "dark" ? "#151922" : "#FFFFFF";
  const chartText  = mode === "dark" ? "#9AA4B2" : "#475569";
  const chartGrid  = mode === "dark" ? "#2E3542" : "#E2E8F0";
  const chartTooltipBg = mode === "dark" ? "#1B202A" : "#F2F4F7";

  const colorHashCodes = ["#8992d4", "#ca8787", "#98cabb", "#d8b349"];
  const sign = {
    acos: {
      valueSuffix: "%",
      valuePrefix: "",
    },
    tacos: {
      valueSuffix: "%",
      valuePrefix: "",
    },
    roas: {
      valueSuffix: "",
      valuePrefix: "",
    },
    spend: {
      valueSuffix: "",
      valuePrefix: currency_sign,
    },
    sales: {
      valueSuffix: "",
      valuePrefix: currency_sign,
    },
    cpc: {
      valueSuffix: "",
      valuePrefix: currency_sign,
    },
    cvr: {
      valueSuffix: "",
      valuePrefix: "",
    },
    unit_ordered: {
      valueSuffix: "",
      valuePrefix: "",
    },
    clicks: {
      valueSuffix: "",
      valuePrefix: "",
    },
    impressions: {
      valueSuffix: "",
      valuePrefix: "",
    },
    ctr: {
      valueSuffix: "%",
      valuePrefix: "",
    },
    ad_sales_percentage: {
      valueSuffix: "%",
      valuePrefix: "",
    },
    spc: {
      valueSuffix: "",
      valuePrefix: currency_sign,
    },
  };

  useEffect(() => {
    if (chartXAxis?.length === 0 || chartSeries?.length === 0) return;
    Highcharts.chart("line-chart", {
      chart: {
        renderTo: "sales-by-week-graph",
        height: "480px",
        backgroundColor: chartBg,
      },
      type: "column",
      title: "",
      xAxis: {
        title: {
          text: "Date",
          style: { color: chartText },
        },
        style: { color: chartText },
        categories: chartXAxis,
        labels: {
          style: { color: chartText },
        },
        lineColor: chartGrid,
        gridLineColor: chartGrid,
      },
      yAxis: [
        {
          title: { text: "" },
          labels: {
            formatter: function () { return this.value?.toLocaleString(); },
            style: { color: chartText },
          },
          gridLineColor: chartGrid,
        },
        {
          title: { text: "" },
          opposite: true,
          labels: {
            formatter: function () { return this.value?.toLocaleString(); },
            style: { color: chartText },
          },
          gridLineColor: chartGrid,
        },
        {
          title: { text: "" },
          opposite: true,
          labels: {
            formatter: function () { return this.value?.toLocaleString() + "%"; },
            style: { color: chartText },
          },
          gridLineColor: chartGrid,
        },
      ],
      grid: {
        borderColor: chartGrid,
        strokeDashArray: 4,
      },
      legend: {
        itemStyle: { color: chartText },
        itemHoverStyle: { color: chartText },
      },
      series: chartSeries?.map((d, i) => ({
        name: d?.name,
        type: i == 3 ? "line" : "column",
        color: colorHashCodes?.[i] || "#A52A2A",
        data: d?.data,
        borderColor: chartBg,
        borderWidth: 2,
        yAxis: sign?.[apiResAdvDailyTrends[d?.name]]?.valuePrefix
          ? 1
          : sign?.[apiResAdvDailyTrends[d?.name]]?.valueSuffix
          ? 2
          : 0,
      })),
      tooltip: {
        useHTML: true,
        shared: true,
        backgroundColor: chartTooltipBg,
        borderColor: chartGrid,
        style: {
          color: chartText,
          fontSize: "14px",
          padding: "10px",
        },
        pointFormatter: function () {
          return (
            '<span style="color:' +
            this.color +
            '">\u25CF</span> ' +
            "<span>" +
            this.series.name +
            "</span>" +
            ": <b>" +
            sign?.[apiResAdvDailyTrends[this.series.name]]?.valuePrefix +
            this.y?.toLocaleString() +
            sign?.[apiResAdvDailyTrends[this.series.name]]?.valueSuffix +
            "</b><br/>"
          );
        },
      },
    });
  }, [chartSeries, mode]);

  const chartRef = useRef(null);
  const handleExportPDF = () => {
    savePDF(chartRef.current, { paperSize: "auto", fileName: "chart.pdf" });
  };

  const exportHeaderAmazon = [
    { value: "Date", type: String },
    { value: "ACoS", type: String },
    { value: "RoAS", type: String },
    { value: "Spend", type: String },
    { value: "Total Sales", type: String },
    { value: "CPC", type: String },
    { value: "CVR", type: String },
    { value: "Orders", type: String },
    { value: "Clicks", type: String },
    { value: "Impressions", type: String },
    { value: "CTR", type: String },
    { value: "SPC", type: String },

    // { value: "Ad Sales Percentage", type: String },
    // { value: "TACoS", type: String },
  ];

  const downloadXlAmazon = async () => {
    let dataRow = [];
    await exportPerformanceTrendGraph?.map((d) => {
      const newList = [
        d?.report_date,
        d?.acos,
        d?.roas,
        d?.spend,
        d?.sales,
        d?.cpc,
        d?.cvr,
        d?.unit_ordered,
        d?.clicks,
        d?.impressions,
        d?.ctr,
        d?.spc,
        // d?.ad_sales_percentage,
        // d?.tacos,
      ];
      dataRow = [
        ...dataRow,
        newList.map((d) => {
          return { value: d };
        }),
      ];
    });
    const data = [exportHeaderAmazon, ...dataRow];
    await writeXlsxFile(data, {
      fileName: "Daily Performance Trend.xlsx",
    });
    message.destroy();
  };

  return (
    <>
      <div className="card card-xxl-stretch mb-5 mb-xl-8">
        <div className="card-header border-bottom-dashed ">
          <h3 className="card-title align-items-start flex-column">
            <span className="card-label fw-bolder ">
              Daily Performance Trend
            </span>
          </h3>
          <div className="card-toolbar d-flex align-items-center">
            <Select
              className="w-200px"
              size="large"
              placeholder="Select"
              mode="multiple"
              onChange={(e) => {
                message.destroy();
                if (e?.length <= 4) {
                  setDailyPerformanceTrendChartLoading(true);
                  setSelectedFilter(e);
                  onChangeMatricsFilter(e);
                } else {
                  message.warning("Select Only 4 Options");
                }
              }}
              maxTagCount={"responsive"}
              value={selectedFilter}
              options={advDailyTrendData?.map((d, i) => {
                return { label: d?.label, value: d?.value };
              })}
            />
            <div className="d-flex justify-content-end mb-0 ms-5">
              <span
                className="d-flex align-items-center cursor-pointer me-5"
                onClick={() => {
                  handleExportPDF();
                }}
              >
                <Tooltip title="Download PDF" placement="bottom">
                  <FilePdfOutlined className="fs-1" style={{ color: "red" }} />
                </Tooltip>
              </span>
              <span
                className="d-flex align-items-center cursor-pointer"
                onClick={() => {
                  // handleExportPDF();
                  downloadXlAmazon();
                }}
              >
                <Tooltip title="Download Excel" placement="bottom">
                  <FileExcelOutlined
                    className="fs-1"
                    style={{ color: "#4caf50" }}
                  />
                </Tooltip>
              </span>
            </div>
          </div>
        </div>

        <div className="card-body py-2">
          {dailyPerformanceTrendChartLoading ? (
            <div style={{ height: 480, display: "flex", flexDirection: "column", gap: 0, padding: "8px 4px 4px" }}>
              {/* Bars + grid */}
              <div style={{ flex: 1, display: "flex", alignItems: "flex-end", gap: 5, position: "relative", paddingBottom: 2 }}>
                {[55,78,42,88,63,70,48,66,82,52,74,58,68,44,76,60,85,50,65,72].map((h, i) => (
                  <div key={i} style={{ flex: 1, display: "flex", gap: 2, alignItems: "flex-end", height: "100%" }}>
                    <div style={{ flex: 1, height: `${h}%` }}>
                      <Skeleton.Node active style={{ width: "100%", height: "100%", borderRadius: "3px 3px 0 0" }}>
                        <span />
                      </Skeleton.Node>
                    </div>
                    <div style={{ flex: 1, height: `${Math.round(h * 0.58)}%` }}>
                      <Skeleton.Node active style={{ width: "100%", height: "100%", borderRadius: "3px 3px 0 0" }}>
                        <span />
                      </Skeleton.Node>
                    </div>
                    <div style={{ flex: 1, height: `${Math.round(h * 0.75)}%` }}>
                      <Skeleton.Node active style={{ width: "100%", height: "100%", borderRadius: "3px 3px 0 0" }}>
                        <span />
                      </Skeleton.Node>
                    </div>
                  </div>
                ))}
              </div>
              {/* X-axis baseline */}
              <div style={{ height: 1, background: chartGrid, margin: "0 0 6px" }} />
              {/* X-axis labels */}
              <div style={{ display: "flex", gap: 5 }}>
                {Array(20).fill(0).map((_, i) => (
                  <div key={i} style={{ flex: 1 }}>
                    <Skeleton.Input active size="small" style={{ width: "100%", height: 8, minWidth: "unset" }} />
                  </div>
                ))}
              </div>
              {/* Legend */}
              <div style={{ display: "flex", justifyContent: "center", gap: 20, paddingTop: 14 }}>
                {colorHashCodes.map((color, i) => (
                  <div key={i} style={{ display: "flex", alignItems: "center", gap: 7 }}>
                    <div style={{ width: 10, height: 10, borderRadius: "50%", background: color, opacity: 0.35, flexShrink: 0 }} />
                    <Skeleton.Input active size="small" style={{ width: 58, height: 9 }} />
                  </div>
                ))}
              </div>
            </div>
          ) : chartSeries?.length != 0 && chartXAxis?.length != 0 ? (
            <div id="line-chart" ref={chartRef}></div>
          ) : (
            <NoData height={"225px"} type="new" />
          )}
        </div>
      </div>
    </>
  );
}
