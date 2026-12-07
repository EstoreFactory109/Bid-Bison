import { useCallback, useEffect, useState } from "react";
import { Input, Segmented } from "antd";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { getTableLoading } from "../../../../config";
import NoData from "../../../../component/no-data";
import { Wrapper } from "../manage-user/style";
import ActivityDrawer from "./activity-drawer";
import LastActiveBadge from "./last-active-badge";
import { useNow, usePolling } from "./use-polling";
import { formatDuration } from "./activity-format";

/**
 * Admin -> User Activity: which customers (sellers, organizations, agencies) are using Bid
 * Bison right now and on which page, who was active recently, and per customer every page
 * they opened and for how long (the drawer). Refreshes every 30 s.
 * Backend: GET /admin/user-activity (services/user-activity.service.ts).
 */

interface ActivityUser {
  user_id: number;
  name: string;
  email: string | null;
  brand: string | null;
  user_type: string | null;
  last_active_at: number;
  is_active_now: boolean;
  current_page: { label: string; path: string; since?: number; seconds?: number } | null;
}

interface Overview {
  active_now: ActivityUser[];
  recent: ActivityUser[];
}

const RANGES = [
  { value: "1h", label: "Last hour" },
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
];
const REFRESH_MS = 30_000;

const Initials = ({ name }: { name: string }) => {
  const letters = String(name || "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  return (
    <span className="symbol symbol-35px flex-shrink-0">
      <span className="symbol-label bg-light-success text-success fw-bold fs-7">{letters}</span>
    </span>
  );
};

const UserActivity = () => {
  const [range, setRange] = useState("24h");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<ActivityUser | null>(null);
  const now = useNow();

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 350);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    const params = new URLSearchParams({ since: range });
    if (query) params.set("search", query);
    const res = await MakeApiCall(`admin/user-activity?${params.toString()}`, "get", null, true);
    if (res?.status) {
      setData(((res.data as any)?.data ?? null) as Overview | null);
      setError("");
    } else {
      setError(res?.message || "Could not load user activity");
    }
  }, [range, query]);

  usePolling(load, REFRESH_MS);

  const activeNow = data?.active_now ?? [];
  const recent = data?.recent ?? [];

  return (
    <Wrapper>
      <div className="container-fluid" id="kt_content_container">
        <div className="row g-5 mb-5">
          <div className="col-12 d-flex flex-wrap gap-3 align-items-center">
            <Input
              style={{ width: "300px", display: "flex", alignItems: "center" }}
              prefix={<i className="ki-outline ki-magnifier text-gray-800 fs-3" style={{ display: "flex", lineHeight: 1 }} />}
              className="manage-user-search"
              placeholder="Search name, email or brand…"
              size="large"
              allowClear
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Segmented size="large" value={range} options={RANGES} onChange={(v) => setRange(String(v))} />
            <span className="text-muted fs-7 ms-md-auto">Updates every 30 seconds. History is kept for 90 days.</span>
          </div>
        </div>

        {error && <div className="alert alert-danger py-3">{error}</div>}

        {/* Active now */}
        <div className="card mb-5">
          <div className="card-header align-items-center min-h-50px">
            <div className="d-flex align-items-center gap-2">
              <span className="rounded-circle" style={{ width: 9, height: 9, background: "#17c653" }} />
              <h3 className="card-title fw-bold m-0">Active now</h3>
              <span className="badge badge-light-success">{activeNow.length}</span>
            </div>
          </div>
          <div className="card-body py-4">
            {!data ? (
              <div className="text-muted py-4">Loading…</div>
            ) : activeNow.length === 0 ? (
              <div className="text-muted text-center py-6">Nobody is using Bid Bison right now.</div>
            ) : (
              <div className="row g-3">
                {activeNow.map((u) => (
                  <div className="col-12 col-md-6 col-xl-4" key={u.user_id}>
                    <button
                      type="button"
                      className="btn btn-light w-100 text-start d-flex align-items-center gap-3 px-4 py-3"
                      onClick={() => setSelected(u)}
                    >
                      <Initials name={u.name} />
                      <div className="min-w-0 flex-grow-1">
                        <div className="fw-bold text-truncate">{u.name}</div>
                        <div className="text-muted fs-7 text-truncate">
                          {u.current_page ? (
                            <>On <span className="text-gray-800">{u.current_page.label}</span>
                              {(u.current_page.seconds ?? 0) >= 5 && ` · ${formatDuration(u.current_page.seconds)}`}</>
                          ) : "Using Bid Bison"}
                        </div>
                      </div>
                      <i className="ki-outline ki-right fs-4 text-muted" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Recently active */}
        <div className="card card-xxl-stretch mb-5">
          <div className="card-header align-items-center min-h-50px">
            <h3 className="card-title fw-bold m-0">
              Recently active <span className="text-muted fs-7 ms-2">{recent.length}</span>
            </h3>
          </div>
          <div className="card-body py-2">
            <div className="table-responsive">
              <table className="table align-middle table-row-dashed table-row-gray-300 gy-4 gs-4 gx-4 border-top-d">
                <thead>
                  <tr className="fw-bolder text-dark bg-white">
                    <th className="min-w-200px">User</th>
                    <th className="min-w-100px">Type</th>
                    <th className="min-w-150px">Brand</th>
                    <th className="min-w-125px">Last active</th>
                    <th className="min-w-150px">Last page</th>
                    <th className="min-w-100px text-center">Activity</th>
                  </tr>
                </thead>
                <tbody>
                  {!data ? (
                    getTableLoading(6)
                  ) : recent.length > 0 ? (
                    recent.map((u) => (
                      <tr className="bg-light" key={u.user_id}>
                        <td>
                          <div className="d-flex flex-column">
                            <span className="text-gray-900 fw-bolder">{u.name}</span>
                            <span style={{ fontSize: "11px" }}>{u.email}</span>
                          </div>
                        </td>
                        <td>{u.user_type || "-"}</td>
                        <td>{u.brand || "-"}</td>
                        <td><LastActiveBadge lastActiveAt={u.last_active_at} isActiveNow={false} now={now} /></td>
                        <td>{u.current_page?.label || "-"}</td>
                        <td className="text-center">
                          <button type="button" className="btn btn-sm btn-light-primary" onClick={() => setSelected(u)}>
                            View activity
                          </button>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={6}><NoData type="new" /></td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
      <ActivityDrawer userId={selected?.user_id ?? null} title={selected?.name} onClose={() => setSelected(null)} />
    </Wrapper>
  );
};

export default UserActivity;
