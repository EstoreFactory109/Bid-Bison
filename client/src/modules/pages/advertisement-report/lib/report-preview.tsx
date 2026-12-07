import { Alert, Modal, Spin, Table } from "antd";
import React, { useEffect, useState } from "react";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { numberWithCommas } from "../../../../utils/format";

/**
 * On-screen preview of a report on the Advertisement Report page: the first rows of exactly
 * what the download holds (GET report-preview/:slug, same query as the Excel export) and how
 * many rows the file has. Read only; "Download" stays the way to get every row.
 */

export interface PreviewRequest {
  /** Export slug, e.g. "sp-campaigns-report-export". */
  slug: string;
  /** The report's display name, for the title. */
  title: string;
  /** start_date, end_date, marketplace_id, profile_id as for the download. */
  query: string;
}

interface PreviewData {
  columns: string[];
  rows: Record<string, unknown>[];
  total: number;
  capped: boolean;
}

// "campaign_budget_amount" -> "Campaign Budget Amount"; Amazon's short forms kept upper case.
const UPPER = new Set(["id", "asin", "sku", "cpc", "ctr", "acos", "roas", "ntb", "url", "tv"]);
export const columnTitle = (key: string): string =>
  key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((w) => (UPPER.has(w.toLowerCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(" ");

/** Numbers with separators and at most two decimals; ids (long digit strings) left as they are. */
export const cellText = (v: unknown): string => {
  if (v == null || v === "") return "-";
  if (typeof v === "number" && Number.isFinite(v)) {
    const rounded = Math.round(v * 100) / 100;
    const [whole, dec] = String(rounded).split(".");
    return `${numberWithCommas(whole) || whole}${dec ? `.${dec}` : ""}`;
  }
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
};

export default function ReportPreview({ request, onClose }: { request: PreviewRequest | null; onClose: () => void }) {
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<PreviewData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!request) return;
    let live = true;
    setLoading(true);
    setData(null);
    setError(null);
    (MakeApiCall(`report-preview/${request.slug}?${request.query}`, "get", null, true) as Promise<any>)
      .then((res) => {
        if (!live) return;
        if (res?.status) setData((res?.data?.data ?? null) as PreviewData | null);
        else setError(res?.message || "The preview could not be loaded. Please try again.");
      })
      .catch(() => live && setError("The preview could not be loaded. Please try again."))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [request]);

  const columns = (data?.columns ?? []).map((key) => ({
    title: columnTitle(key),
    dataIndex: key,
    key,
    ellipsis: true,
    width: Math.min(260, Math.max(110, columnTitle(key).length * 9)),
    render: (v: unknown) => cellText(v),
  }));

  return (
    <Modal
      open={!!request}
      onCancel={onClose}
      footer={null}
      width="90vw"
      title={request ? `Preview: ${request.title}` : ""}
      destroyOnClose
    >
      {loading ? (
        <div className="text-center py-10"><Spin /></div>
      ) : error ? (
        <Alert type="error" showIcon message={error} />
      ) : !data || data.total === 0 ? (
        <Alert type="info" showIcon message="No data for the selected dates and marketplace." />
      ) : (
        <>
          <div className="text-muted fs-7 mb-3">
            Showing the first {Math.min(data.rows.length, data.total)} of {numberWithCommas(data.total)} rows
            {data.capped ? " (the download stops at 50,000 rows)" : ""}. Download the report for every row.
          </div>
          <Table
            size="small"
            rowKey={(_, i) => String(i)}
            columns={columns}
            dataSource={data.rows}
            pagination={false}
            scroll={{ x: "max-content", y: "60vh" }}
          />
        </>
      )}
    </Modal>
  );
}
