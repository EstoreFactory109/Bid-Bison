import { useCallback, useEffect, useRef, useState } from "react";
import { Input, Popconfirm, Switch, Tag, Tooltip } from "antd";
import moment from "moment";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { ConvertParams, DefaultPerPage, DisplayNotification, getTableLoading } from "../../../../config";
import NoData from "../../../../component/no-data";
import Pagination from "../../../../component/esf-table/lib/pagination";
import { useLatestRequest } from "../../../../core/report/useLatestRequest";
import { usePagination } from "../../../../core/report/usePagination";
import { useDebouncedSearch } from "../../../../core/report/useDebouncedSearch";
import { Wrapper } from "../manage-user/style";
import InviteModal from "./lib/invite-modal";
import AssignAccountsModal from "./lib/assign-accounts-modal";

interface Filters {
  page: number;
  per_page: number;
  search: string;
}

const STATE_TAGS: Record<string, { label: string; color: string }> = {
  active: { label: "Active", color: "green" },
  disabled: { label: "Disabled", color: "default" },
  invited: { label: "Invited", color: "blue" },
  invite_expired: { label: "Invite expired", color: "orange" },
};

/**
 * Super admin: invite account managers and choose which seller accounts each can open.
 * A manager signs in to their own portal and sees only those accounts.
 */
const AccountManagers = () => {
  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [searchInput, setSearchInput] = useState("");
  const [filters, setFilters] = useState<Filters>({ page: 1, per_page: DefaultPerPage, search: "" });
  const [inviteOpen, setInviteOpen] = useState(false);
  const [assignFor, setAssignFor] = useState<{ id: number; name: string } | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const filtersRef = useRef(filters);
  useEffect(() => {
    filtersRef.current = filters;
  });

  // Only the newest list request may fill the table (paging and search can overlap).
  const beginRequest = useLatestRequest();
  const load = useCallback(async (f: Filters) => {
    const isLatest = beginRequest();
    setLoading(true);
    const res: any = await MakeApiCall(`admin/account-managers${ConvertParams(f)}`, "get", null, true);
    if (!isLatest()) return;
    setLoading(false);
    if (res?.status) {
      setRows(res?.data?.data?.records ?? []);
      setTotal(res?.data?.data?.pagination?.totalCount ?? 0);
    } else {
      DisplayNotification("error", "Error", res?.message);
    }
  }, [beginRequest]);

  const reload = () => load(filtersRef.current);
  /** Store the next filters and load them. */
  const loadFilters = (next: Filters) => {
    setFilters(next);
    load(next);
  };

  useEffect(() => {
    load(filters);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Debounced server-side search (page 1).
  useDebouncedSearch(
    searchInput.trim(),
    () => loadFilters({ ...filtersRef.current, page: 1, search: searchInput.trim() }),
    400
  );

  const act = async (id: number, url: string, method: string, body: unknown, success: string) => {
    setBusyId(id);
    const res: any = await MakeApiCall(url, method, body, true);
    setBusyId(null);
    if (res?.status) {
      DisplayNotification("success", "Done", success);
      reload();
    } else {
      DisplayNotification("error", "Error", res?.message);
    }
  };

  const { onPageNo, onPerPage } = usePagination({ filters, reload: loadFilters, perPageKey: "per_page" });

  return (
    <>
      <Wrapper>
        <div className="container-fluid" id="kt_content_container">
          <div className="row g-5 mb-5">
            <div className="col-md-6">
              <Input
                style={{ width: "300px", display: "flex", alignItems: "center" }}
                prefix={
                  <i
                    className="ki-outline ki-magnifier text-gray-800 fs-3"
                    style={{ display: "flex", lineHeight: 1 }}
                  />
                }
                className="manage-user-search"
                placeholder="Search name / email..."
                size="large"
                allowClear
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>
            <div className="col-md-6 text-md-end">
              <span className="btn fs-7 btn-primary fw-bold" onClick={() => setInviteOpen(true)}>
                Invite Account Manager
              </span>
            </div>
          </div>

          <div className="card card-xxl-stretch mb-5 mb-xl-8">
            <div className="card-body py-2">
              <div className="table-responsive">
                <table className="table align-middle table-row-dashed table-row-gray-300 gy-4 gs-4 gx-4 border-top-d">
                  <thead>
                    <tr className="fw-bolder text-dark bg-white">
                      <th className="min-w-50px text-center">#</th>
                      <th className="min-w-200px">Account Manager</th>
                      <th className="min-w-125px text-center">Status</th>
                      <th className="min-w-100px text-center">Accounts</th>
                      <th className="min-w-150px">Invited</th>
                      <th className="min-w-150px">Last active</th>
                      <th className="min-w-200px text-center">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading ? (
                      getTableLoading(7)
                    ) : rows.length > 0 ? (
                      rows.map((d: any, i: number) => {
                        const state = STATE_TAGS[d?.state] ?? STATE_TAGS.invited;
                        const accepted = d?.state === "active" || d?.state === "disabled";
                        return (
                          <tr className="bg-light" key={d?.id ?? i}>
                            <td className="text-center">{(filters.page - 1) * filters.per_page + 1 + i}</td>
                            <td>
                              <div className="d-flex flex-column">
                                <span className="text-gray-900 fw-bolder">{d?.name || "-"}</span>
                                <span style={{ fontSize: "11px" }}>{d?.email || "-"}</span>
                              </div>
                            </td>
                            <td className="text-center">
                              {accepted ? (
                                <Switch
                                  checked={d?.state === "active"}
                                  loading={busyId === d?.id}
                                  checkedChildren="Active"
                                  unCheckedChildren="Disabled"
                                  onChange={(checked) =>
                                    act(
                                      d.id,
                                      `admin/account-managers/${d.id}/status`,
                                      "post",
                                      { active: checked },
                                      checked ? "Account manager enabled." : "Account manager disabled."
                                    )
                                  }
                                />
                              ) : (
                                <Tag color={state.color}>{state.label}</Tag>
                              )}
                            </td>
                            <td className="text-center fw-bold">{d?.account_count ?? 0}</td>
                            <td>
                              {d?.last_invited_at || d?.created_at
                                ? moment((d.last_invited_at ?? d.created_at) * 1000).format("MMM D, YYYY")
                                : "-"}
                            </td>
                            <td>{d?.last_active_at ? moment(d.last_active_at * 1000).fromNow() : "-"}</td>
                            <td>
                              <div className="d-flex flex-shrink-0 justify-content-center gap-2">
                                <Tooltip title="Choose accounts">
                                  <span
                                    className="btn btn-sm btn-light-primary fw-bold"
                                    onClick={() => setAssignFor({ id: d.id, name: d.name })}
                                  >
                                    Assign accounts
                                  </span>
                                </Tooltip>
                                {!accepted && (
                                  <Tooltip title="Send a new invitation email">
                                    <span
                                      className="btn btn-icon bg-light btn-active-color-success btn-sm"
                                      style={{ pointerEvents: busyId === d.id ? "none" : "auto" }}
                                      onClick={() =>
                                        act(
                                          d.id,
                                          `admin/account-managers/${d.id}/resend-invite`,
                                          "post",
                                          {},
                                          `Invitation sent again to ${d.email}.`
                                        )
                                      }
                                    >
                                      <i className="ki-outline ki-send fs-2 text-success" />
                                    </span>
                                  </Tooltip>
                                )}
                                <Popconfirm
                                  title="Remove account manager"
                                  description="They lose access to every assigned account at once."
                                  onConfirm={() =>
                                    act(d.id, `admin/account-managers/${d.id}`, "delete", null, "Account manager removed.")
                                  }
                                  okText="Remove"
                                  cancelText="Cancel"
                                >
                                  <span className="btn btn-icon bg-light btn-active-color-primary btn-sm">
                                    <i className="ki-outline ki-trash fs-2 text-primary" />
                                  </span>
                                </Popconfirm>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    ) : (
                      <tr>
                        <td colSpan={7}>
                          <NoData type="new" />
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                <Pagination
                  loading={loading}
                  pageSize={filters.per_page}
                  page={filters.page}
                  totalPage={total}
                  onPerPage={onPerPage}
                  onPageNo={onPageNo}
                />
              </div>
            </div>
          </div>
        </div>
      </Wrapper>

      <InviteModal open={inviteOpen} onClose={() => setInviteOpen(false)} onInvited={reload} />
      <AssignAccountsModal manager={assignFor} onClose={() => setAssignFor(null)} onSaved={reload} />
    </>
  );
};

export default AccountManagers;
