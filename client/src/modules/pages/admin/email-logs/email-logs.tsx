import { useCallback, useEffect, useRef, useState } from "react";
import { DatePicker, Input, Select, Tooltip } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { MakeApiCall } from "../../../../apis/make-api-call";
import {
  ConvertParams,
  DefaultPerPage,
  DisplayNotification,
  getTableLoading,
} from "../../../../config";
import NoData from "../../../../component/no-data";
import Pagination from "../../../../component/esf-table/lib/pagination";
import { useLatestRequest } from "../../../../core/report/useLatestRequest";
import { usePagination } from "../../../../core/report/usePagination";
import { useDebouncedSearch } from "../../../../core/report/useDebouncedSearch";
import { Wrapper } from "../manage-user/style";
import EmailPreviewModal, { isTeamRecipient } from "./email-preview-modal";

/**
 * Admin → Email Logs: every email sent to a user (team notifications are not
 * logged), newest first, kept for 30 days. "Sent" means our mail server (SES)
 * accepted it; "Failed" means sending errored, with the reason on hover.
 */

interface Filters {
  page: number;
  "per-page": number;
  search: string;
  status: string;
  from?: number;
  to?: number;
}

interface EmailLogRow {
  id: number;
  user_id: number | null;
  user_name: string | null;
  recipient: string;
  email_name: string;
  subject: string | null;
  status: "sent" | "failed";
  detail: string | null;
  sent_at: number;
}

const STATUS: Record<EmailLogRow["status"], { label: string; className: string }> = {
  sent: { label: "Sent", className: "badge-light-success" },
  failed: { label: "Failed", className: "badge-light-danger" },
};

const STATUS_OPTIONS = [
  { value: "", label: "All statuses" },
  ...Object.entries(STATUS).map(([value, s]) => ({ value, label: s.label })),
];

const RANGE_PRESETS: { label: string; value: [Dayjs, Dayjs] }[] = [
  { label: "Today", value: [dayjs().startOf("day"), dayjs().endOf("day")] },
  { label: "Yesterday", value: [dayjs().subtract(1, "d").startOf("day"), dayjs().subtract(1, "d").endOf("day")] },
  { label: "Last 7 days", value: [dayjs().subtract(6, "d").startOf("day"), dayjs().endOf("day")] },
  { label: "Last 30 days", value: [dayjs().subtract(29, "d").startOf("day"), dayjs().endOf("day")] },
];

const formatTime = (sec: number) => dayjs.unix(sec).format("MMM D, YYYY h:mm A");

const EmailLogs = () => {
  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState<EmailLogRow[]>([]);
  // The log whose email is open in the View modal.
  const [viewId, setViewId] = useState<number | null>(null);
  const [totalPage, setTotalPage] = useState(0);
  const [searchInput, setSearchInput] = useState("");
  const [range, setRange] = useState<[Dayjs | null, Dayjs | null] | null>(null);
  const [all_filters, set_all_filters] = useState<Filters>({
    page: 1,
    "per-page": DefaultPerPage,
    search: "",
    status: "",
  });

  const filtersRef = useRef(all_filters);
  useEffect(() => {
    filtersRef.current = all_filters;
  });

  // Only the newest list request may fill the table (paging and search can overlap).
  const beginRequest = useLatestRequest();
  const GetLogs = useCallback(async (filters: Filters) => {
    const isLatest = beginRequest();
    setLoading(true);
    const response = await MakeApiCall(
      `admin/email-logs${ConvertParams(filters)}`,
      "get",
      null,
      true
    );
    if (!isLatest()) return;
    setLoading(false);
    if (response?.status) {
      setTotalPage((response?.data as any)?.pagination?.totalCount ?? 0);
      setRows((response?.data as any)?.records ?? []);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  }, [beginRequest]);

  /** Store the next filters and load them. */
  const reload = (next: Filters) => {
    set_all_filters(next);
    GetLogs(next);
  };
  const applyFilters = (patch: Partial<Filters>) => reload({ ...filtersRef.current, page: 1, ...patch });

  useEffect(() => {
    GetLogs(all_filters);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Debounced server-side search (page 1).
  useDebouncedSearch(searchInput.trim(), () => applyFilters({ search: searchInput.trim() }), 400);

  const onRangeChange = (value: [Dayjs | null, Dayjs | null] | null) => {
    setRange(value);
    applyFilters({
      from: value?.[0] ? value[0].startOf("day").unix() : undefined,
      to: value?.[1] ? value[1].endOf("day").unix() : undefined,
    });
  };

  const { onPageNo, onPerPage } = usePagination({ filters: all_filters, reload });

  return (
    <Wrapper>
      <div className="container-fluid" id="kt_content_container">
        <div className="row g-5 mb-5">
          <div className="col-12 d-flex flex-wrap gap-3 align-items-center">
            <Input
              style={{ width: "300px", display: "flex", alignItems: "center" }}
              prefix={
                <i
                  className="ki-outline ki-magnifier text-gray-800 fs-3"
                  style={{ display: "flex", lineHeight: 1 }}
                />
              }
              className="manage-user-search"
              placeholder="Search email name, user name or email…"
              size="large"
              allowClear
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
            <DatePicker.RangePicker
              size="large"
              allowClear
              format="MMM DD, YYYY"
              presets={RANGE_PRESETS}
              // Logs only go back 30 days.
              disabledDate={(d) =>
                d.isAfter(dayjs().endOf("day")) || d.isBefore(dayjs().subtract(30, "d").startOf("day"))
              }
              value={range}
              onChange={(v) => onRangeChange(v as [Dayjs | null, Dayjs | null] | null)}
            />
            <Select
              size="large"
              style={{ width: "180px" }}
              value={all_filters.status}
              options={STATUS_OPTIONS}
              onChange={(status) => applyFilters({ status })}
            />
            <span className="text-muted fs-7 ms-md-auto">
              Logs are kept for 30 days.
            </span>
          </div>
        </div>

        <div className="row gy-5 g-xl-5">
          <div className="col-xxl-12">
            <div className="card card-xxl-stretch mb-5 mb-xl-8">
              <div className="card-body py-2">
                <div className="table-responsive">
                  <table className="table align-middle table-row-dashed table-row-gray-300 gy-4 gs-4 gx-4 border-top-d">
                    <thead>
                      <tr className="fw-bolder text-dark bg-white">
                        <th className="min-w-50px text-center">#</th>
                        <th className="min-w-175px">Sent</th>
                        <th className="min-w-200px">User</th>
                        <th className="min-w-250px">Email</th>
                        <th className="min-w-125px text-center">Status</th>
                        <th className="min-w-100px text-center">Email</th>
                      </tr>
                    </thead>
                    <tbody>
                      {loading ? (
                        getTableLoading(6)
                      ) : rows.length > 0 ? (
                        rows.map((d, i) => {
                          const status = STATUS[d.status] ?? STATUS.sent;
                          const badge = (
                            <span className={`badge ${status.className} fw-bold`}>
                              {status.label}
                            </span>
                          );
                          return (
                            <tr className="bg-light" key={d.id}>
                              <td className="text-center">
                                {(all_filters.page - 1) * all_filters["per-page"] + 1 + i}
                              </td>
                              <td>{formatTime(d.sent_at)}</td>
                              <td>
                                <div className="d-flex flex-column">
                                  <span className="text-gray-900 fw-bolder">
                                    {d.user_name || (isTeamRecipient(d.recipient) ? "Team" : "-")}
                                  </span>
                                  <span style={{ fontSize: "11px" }}>{d.recipient}</span>
                                </div>
                              </td>
                              <td>
                                <div className="d-flex flex-column">
                                  <span className="text-gray-900 fw-bolder">{d.email_name}</span>
                                  <span style={{ fontSize: "11px" }}>{d.subject || "-"}</span>
                                </div>
                              </td>
                              <td className="text-center">
                                {d.detail ? <Tooltip title={d.detail}>{badge}</Tooltip> : badge}
                              </td>
                              <td className="text-center">
                                <button type="button" className="btn btn-sm btn-light-primary" onClick={() => setViewId(d.id)}>
                                  View
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      ) : (
                        <tr>
                          <td colSpan={6}>
                            <NoData type="new" />
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                  <Pagination
                    loading={loading}
                    pageSize={all_filters["per-page"]}
                    page={all_filters.page}
                    totalPage={totalPage}
                    onPerPage={onPerPage}
                    onPageNo={onPageNo}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <EmailPreviewModal logId={viewId} onClose={() => setViewId(null)} />
    </Wrapper>
  );
};

export default EmailLogs;
