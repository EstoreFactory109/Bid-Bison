import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Input, Tag, message } from "antd";
import moment from "moment";
import { MakeApiCall } from "../../../apis/make-api-call";
import { GlobalContext } from "../../../commonContext";
import { ConvertParams, DefaultPerPage, DisplayNotification, getTableLoading } from "../../../config";
import NoData from "../../../component/no-data";
import Pagination from "../../../component/esf-table/lib/pagination";
import { Wrapper } from "../admin/manage-user/style";
import { storeStaffSwitch } from "../../../core/auth/enterAccount";

interface Filters {
  page: number;
  per_page: number;
  search: string;
}

const PLAN_LABELS: Record<string, { label: string; color: string }> = {
  active: { label: "Active", color: "green" },
  trialing: { label: "Trial", color: "blue" },
  canceling: { label: "Canceling", color: "orange" },
  past_due: { label: "Past due", color: "red" },
  paused: { label: "Paused", color: "default" },
  canceled: { label: "Canceled", color: "default" },
  inactive: { label: "Inactive", color: "default" },
};

const AUTOPILOT_LABELS: Record<string, { label: string; color: string }> = {
  auto: { label: "On", color: "green" },
  suggest: { label: "On (ask first)", color: "blue" },
  paused: { label: "Paused", color: "orange" },
};

function formatSales(row: any): string {
  if (row?.sales_30d == null) return "-";
  const amount = Number(row.sales_30d ?? 0);
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: row?.sales_30d_currency || "USD",
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return Math.round(amount).toLocaleString();
  }
}

/** Account manager portal: the seller accounts the admin assigned, each one a click away. */
const MyAccounts = () => {
  const contextValue = useContext(GlobalContext);
  const navigate = useNavigate();

  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [openingId, setOpeningId] = useState<number | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [filters, setFilters] = useState<Filters>({ page: 1, per_page: DefaultPerPage, search: "" });

  const filtersRef = useRef(filters);
  useEffect(() => {
    filtersRef.current = filters;
  });
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (f: Filters) => {
    setLoading(true);
    const res: any = await MakeApiCall(`account-manager/accounts${ConvertParams(f)}`, "get", null, true);
    setLoading(false);
    if (res?.status) {
      setRows(res?.data?.data?.records ?? []);
      setTotal(res?.data?.data?.pagination?.totalCount ?? 0);
    } else {
      DisplayNotification("error", "Error", res?.message);
    }
  }, []);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      const next = { ...filtersRef.current, page: 1, search: searchInput.trim() };
      setFilters(next);
      load(next);
    }, 400);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [searchInput]); // eslint-disable-line react-hooks/exhaustive-deps

  const openAccount = async (id: number) => {
    setOpeningId(id);
    message.loading("Opening account...", 0);
    const res: any = await MakeApiCall(`account-manager/accounts/${id}/switch`, "get", null, true);
    message.destroy();
    setOpeningId(null);
    if (res?.status && res?.data?.data?.auth_token) {
      storeStaffSwitch(contextValue, res.data.data);
      navigate("/dashboard");
    } else {
      DisplayNotification("error", "Error", res?.message || "Could not open this account.");
    }
  };

  const onPageNo = (page: number) => {
    const next = { ...filtersRef.current, page };
    setFilters(next);
    load(next);
  };
  const onPerPage = (per_page: number) => {
    const next = { ...filtersRef.current, page: 1, per_page };
    setFilters(next);
    load(next);
  };

  return (
    <Wrapper>
      <div className="container-fluid" id="kt_content_container">
        <div className="row g-5 mb-5">
          <div className="col-md-6">
            <Input
              style={{ width: "280px" }}
              prefix={<i className="ki-outline ki-magnifier text-gray-800 fs-1" />}
              className="form-control form-control-solid"
              placeholder="Search name / email..."
              size="large"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
          </div>
        </div>

        <div className="card card-xxl-stretch mb-5 mb-xl-8">
          <div className="card-body py-2">
            <div className="table-responsive">
              <table className="table align-middle table-row-dashed table-row-gray-300 gy-4 gs-4 gx-4 border-top-d">
                <thead>
                  <tr className="fw-bolder text-dark bg-white">
                    <th className="min-w-50px text-center">#</th>
                    <th className="min-w-225px">Account</th>
                    <th className="min-w-100px text-center">Plan</th>
                    <th className="min-w-125px text-end">Sales (30d)</th>
                    <th className="min-w-125px text-center">Autopilot</th>
                    <th className="min-w-150px">Owner last active</th>
                    <th className="min-w-150px text-center">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    getTableLoading(7)
                  ) : rows.length > 0 ? (
                    rows.map((d: any, i: number) => {
                      const plan = PLAN_LABELS[String(d?.stripe_status ?? "")];
                      const autopilot = AUTOPILOT_LABELS[String(d?.autopilot_status ?? "")];
                      return (
                        <tr className="bg-light" key={d?.id ?? i}>
                          <td className="text-center">{(filters.page - 1) * filters.per_page + 1 + i}</td>
                          <td>
                            <div className="d-flex flex-column">
                              <span className="text-gray-900 fw-bolder">
                                {d?.seller_name || d?.company_name || d?.name || "-"}
                              </span>
                              <span style={{ fontSize: "11px" }}>
                                {d?.name}
                                {d?.email ? ` · ${d.email}` : ""}
                              </span>
                            </div>
                          </td>
                          <td className="text-center">
                            {plan ? <Tag color={plan.color}>{plan.label}</Tag> : "-"}
                          </td>
                          <td className="text-end fw-bold">{formatSales(d)}</td>
                          <td className="text-center">
                            {autopilot ? <Tag color={autopilot.color}>{autopilot.label}</Tag> : <span className="text-muted">Off</span>}
                          </td>
                          <td>{d?.last_active_at ? moment(d.last_active_at * 1000).fromNow() : "-"}</td>
                          <td className="text-center">
                            <button
                              className="btn btn-sm btn-primary fw-bold"
                              disabled={openingId !== null}
                              onClick={() => openAccount(d.id)}
                            >
                              {openingId === d.id ? "Opening..." : "Open account"}
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan={7}>
                        {filters.search ? (
                          <NoData type="new" />
                        ) : (
                          <div className="text-center text-muted py-10 fs-6">
                            No accounts are assigned to you yet. Your Bid Bison admin will add them.
                          </div>
                        )}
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
  );
};

export default MyAccounts;
