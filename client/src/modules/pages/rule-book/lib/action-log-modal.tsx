import dayjs from "dayjs";
import React, { useEffect, useState } from "react";
import { Modal } from "react-bootstrap";
import { Select, Tooltip } from "antd";
import { logStatusOf } from "./log-status";
import { lastRunText, valueColumnLabels } from "./run-info";
import { MakeApiCall } from "../../../../apis/make-api-call";
import EsfTable from "../../../../component/esf-table";
import Pagination from "../../../../component/esf-table/lib/pagination";
import NoDataTable from "../../../../component/no-data-table";
import { formatMoneyCents } from "../../../../utils/format";
import {
  ConvertParams,
  DefaultPerPage,
  DisplayNotification,
} from "../../../../config";

export default function (props) {
  const { show, onHide, selectedActionLog, selectedMarketplace } = props;
  // The marketplace's own currency sign (That Mouse UK showed "$" for pounds).
  const currency: string = props.currencySign || "$";

  const [logList, setLogList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [totalPage, setTotalPage] = useState(1);
  const [all_filters, set_all_filters] = useState({
    page: 1,
    "per-page": DefaultPerPage,
    master_rule_id: selectedActionLog?.id,
    marketplace_id: selectedMarketplace,
    // One log status (the server ignores anything it does not know); "" = all.
    status: "",
  });

  const onStatusChange = (status: string) => {
    const next = { ...all_filters, page: 1, status };
    set_all_filters(next);
    setLoading(true);
    GetActionLogList(next);
  };

  useEffect(() => {
    GetActionLogList(all_filters);
  }, []);

  const GetActionLogList = async (filters) => {
    const response = await MakeApiCall(
      `rule-management/get-applied-rule-logs${ConvertParams(filters)}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      setLoading(false);
      const body = response?.data as any;
      setLogList(Array.isArray(body?.records) ? body.records : []);
      setTotalPage(body?.pagination?.totalCount ?? 1);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const onPageNo = (e) => {
    set_all_filters({ ...all_filters, page: e });
    setLoading(true);
    const apiObj = {
      ...all_filters,
      page: e,
      "per-page": all_filters?.["per-page"],
    };
    GetActionLogList(apiObj);
  };

  const onPerPage = (e) => {
    set_all_filters({ ...all_filters, page: 1, "per-page": e });
    setLoading(true);
    const apiObj = {
      ...all_filters,
      page: 1,
      "per-page": e,
    };
    GetActionLogList(apiObj);
  };

  // Only stock rules carry an ASIN. Showing the column unconditionally would add
  // an always-empty column to every bid and budget rule's log.
  const hasAsin = (logList || []).some((r: any) => r?.asin);
  // Old / New Bid only fit a bid rule: a budget rule's columns say budget (lib/run-info.ts).
  const valueLabels = valueColumnLabels(selectedActionLog?.rule_type);
  // A run that changed nothing writes no row: say when the rule last ran and what it checked.
  const lastRun = selectedActionLog?.last_run_summary || selectedActionLog?.last_run_at ? lastRunText(selectedActionLog) : null;

  const columns = [
    {
      title: "#",
      width: 60,
      fixed: "left",
      render: (text, __, i) =>
        (all_filters?.page - 1) * all_filters?.["per-page"] + 1 + i,
    },
    {
      title: "Date",
      key: "date",
      width: 110,
      render: (_, record: any) => {
        if (!record?.date) return "-";
        const d = dayjs(record.date);
        return d.isValid() ? d.format("MMM DD, YYYY") : String(record.date);
      },
    },
    {
      title: "Status",
      dataIndex: "status",
      key: "status",
      width: 130,
      // Label from the row (logStatusOf): a stock rule's summary and pending-pause rows are
      // stored as skipped but are not skips.
      render: (_text, record: any) => {
        const { label, cls, hint } = logStatusOf(record);
        const badge = <span className={`badge ${cls}`}>{label}</span>;
        return hint ? <Tooltip title={hint}>{badge}</Tooltip> : badge;
      },
    },
    {
      title: "Change",
      dataIndex: "display_change_text",
      key: "display_change_text",
      width: 220,
    },
    ...(hasAsin
      ? [
          {
            title: "ASIN",
            dataIndex: "asin",
            key: "asin",
            width: 130,
            render: (text) => text || "-",
          },
        ]
      : []),
    {
      title: "Campaign",
      dataIndex: "campaign_name",
      key: "campaign_name",
      width: 180,
    },
    {
      title: "Ad Group",
      dataIndex: "ad_group_name",
      key: "ad_group_name",
      width: 140,
    },
    {
      title: "Target / Keyword",
      key: "target",
      width: 180,
      render: (text) => (
        <label className="fw-bolder" style={{ textTransform: "capitalize" }}>
          {text?.keyword_text ||
            text?.target_text ||
            text?.targeting_expression_value ||
            "-"}
        </label>
      ),
    },
    {
      title: valueLabels.old,
      key: "old_bid",
      width: 90,
      render: (text) => {
        const v = text?.old_bid ?? text?.old_budget;
        return <span>{v != null ? formatMoneyCents(Number(v), currency) : "-"}</span>;
      },
    },
    {
      title: valueLabels.next,
      key: "new_bid",
      width: 90,
      render: (text) => {
        const v = text?.new_bid ?? text?.new_budget;
        return <span>{v != null ? formatMoneyCents(Number(v), currency) : "-"}</span>;
      },
    },
    {
      title: "Applied At",
      width: 160,
      render: (text) => {
        if (!text?.created_at) return "-";
        const raw = String(text.created_at);
        // created_at was historically stored as MySQL YYYYMMDDHHMMSS in a BIGINT
        // (e.g. 20260630052700). Detect that format and reparse it properly.
        const isDateTimeInt = /^\d{14}$/.test(raw);
        const d = isDateTimeInt
          ? dayjs(raw.replace(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/, "$1-$2-$3 $4:$5:$6"))
          : dayjs(Number(raw));
        return <span>{d.isValid() ? d.format("MMM DD, YYYY HH:mm") : "-"}</span>;
      },
    },
    {
      title: "Remarks",
      dataIndex: "remark",
      key: "remark",
      width: 320,
      // A run summary can be thousands of characters: keep it in its own scroll box so the
      // row stays a normal height and the other columns stay visible.
      render: (text) => (
        <div style={{ maxHeight: 120, overflowY: "auto", whiteSpace: "normal", wordBreak: "break-word" }}>
          {text ?? "-"}
        </div>
      ),
    },
  ];

  return (
    <>
      <Modal
        show={show}
        onHide={() => {
          onHide();
        }}
        size="xl"
        centered
        scrollable
        backdrop="static"
      >
        <Modal.Header closeButton>
          <Modal.Title>Action Logs - {selectedActionLog?.name}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <>
            <div className="d-flex align-items-center gap-2 mb-3">
              <span className="text-muted fs-7">Status</span>
              <Select
                value={all_filters.status}
                onChange={onStatusChange}
                style={{ width: 160 }}
                options={[
                  { value: "", label: "All" },
                  { value: "success", label: "Applied" },
                  { value: "failed", label: "Failed" },
                  { value: "skipped", label: "Skipped, summary or waiting" },
                  { value: "dry_run", label: "Test" },
                ]}
              />
            </div>
            {lastRun && (
              <div className="fs-7 mb-3">
                <span className="text-muted">Last run: </span>{lastRun.line}
                {lastRun.detail && <div className="text-warning">{lastRun.detail}</div>}
              </div>
            )}
            <div className="row">
              <div className="table-responsive">
                {loading ? (
                  <NoDataTable columns={columns} type="loading" />
                ) : logList?.length > 0 ? (
                  <EsfTable
                    columns={columns?.map((d) => ({
                      ...d,
                      // Top-aligned so a tall row never pushes the date and status out of view.
                      onCell: () => ({ style: { verticalAlign: "top" } }),
                    }))}
                    scroll={{
                      x: "max-content",
                      y: 420,
                    }}
                    fixed={true}
                    dataSource={logList}
                    rowKey="key"
                    loading={loading}
                    pagination={false}
                  />
                ) : (
                  <>
                    <NoDataTable columns={columns} type="no-data" />
                  </>
                )}
              </div>
              <Pagination
                loading={loading || logList?.length === 0}
                pageSize={all_filters?.["per-page"]}
                page={all_filters?.page}
                totalPage={totalPage}
                onPerPage={onPerPage}
                onPageNo={onPageNo}
              />
            </div>
            {/* <Pagination
              loading={loading || logList?.length === 0}
              pageSize={pageSize}
              page={page}
              totalPage={totalPage}
              onPerPage={onPerPage}
              onPageNo={onPageNo}
            /> */}
          </>
        </Modal.Body>
        <Modal.Footer>
          <div>
            <button
              className="btn btn-light-danger me-2"
              onClick={() => {
                onHide();
              }}
            >
              Cancel
            </button>
          </div>
        </Modal.Footer>
      </Modal>
    </>
  );
}
