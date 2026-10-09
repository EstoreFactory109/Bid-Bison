import React from "react";
import { Segmented, Tooltip } from "antd";
import { InfoCircleOutlined } from "@ant-design/icons";
import {
  useAttributionWindow,
  type AttributionWindow,
} from "../../core/attribution/attributionWindow";

const TOOLTIP =
  "Sponsored Products sales and orders. Amazon Ads console shows 7-day for sellers, " +
  "14-day for vendors. Sponsored Brands always uses 14-day.";

const OPTIONS = [
  { value: "7d", label: "7-day" },
  { value: "14d", label: "14-day" },
];

/**
 * "Attribution: 7-day | 14-day" — the app-wide Sponsored Products attribution window.
 *
 * Sits beside the date picker on the dashboard and every report page. The choice is
 * shared (core/attribution/attributionWindow), so changing it here applies to every
 * page, survives a reload, and is sent to the API by the request interceptor; each page
 * only has to refetch when `useAttributionWindow()` changes.
 */
const AttributionToggle = ({ className = "" }: { className?: string }) => {
  const [attributionWindow, setAttributionWindow] = useAttributionWindow();

  return (
    <div
      className={`d-flex align-items-center gap-2 ${className}`.trim()}
      style={{ whiteSpace: "nowrap" }}
    >
      <Tooltip title={TOOLTIP}>
        <span className="fs-7 fw-semibold text-gray-700" style={{ cursor: "help" }}>
          Attribution <InfoCircleOutlined style={{ fontSize: 12 }} />
        </span>
      </Tooltip>
      <Segmented
        size="middle"
        value={attributionWindow}
        options={OPTIONS}
        onChange={(v) => setAttributionWindow(v as AttributionWindow)}
        aria-label="Sponsored Products attribution window"
      />
    </div>
  );
};

export default AttributionToggle;
