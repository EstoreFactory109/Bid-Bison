import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Input, Popconfirm, Switch, message } from "antd";
import moment from "moment";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { GlobalContext } from "../../../../commonContext";
import {
  ConvertParams,
  DefaultPerPage,
  DisplayNotification,
  getTableLoading,
} from "../../../../config";
import NoData from "../../../../component/no-data";
import Pagination from "../../../../component/esf-table/lib/pagination";
import {
  getAuthToken,
  setAuthToken,
  setSubUserToken,
} from "../../../../core/auth/tokenStorage";
import { Wrapper } from "../manage-user/style";
import AddAgency from "./lib/add-agency";

interface Filters {
  page: number;
  "per-page": number;
  search: string;
}

const ManageAgencies = () => {
  const contextValue = useContext(GlobalContext);
  const navigate = useNavigate();

  const [loading, setLoading] = useState(false);
  const [isOpenModal, setIsOpenModal] = useState(false);
  const [agency_list, set_agency_list] = useState<any[]>([]);
  const [agency_data, set_agency_data] = useState<Record<string, unknown>>({});
  const [isSwitching, setIsSwitching] = useState(false);
  const [statusBusyId, setStatusBusyId] = useState<number | null>(null);
  const [totalPage, setTotalPage] = useState(0);
  const [searchInput, setSearchInput] = useState("");
  const [all_filters, set_all_filters] = useState<Filters>({
    page: 1,
    "per-page": DefaultPerPage,
    search: "",
  });

  const filtersRef = useRef(all_filters);
  useEffect(() => {
    filtersRef.current = all_filters;
  });
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const GetAgencyList = useCallback(async (filters: Filters) => {
    setLoading(true);
    const response = await MakeApiCall(
      `user/agencies${ConvertParams(filters)}`,
      "get",
      null,
      true
    );
    if (response?.status) {
      setLoading(false);
      setTotalPage((response?.data as any)?.pagination?.totalCount ?? 0);
      set_agency_list((response?.data as any)?.records ?? []);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  }, []);

  useEffect(() => {
    GetAgencyList(all_filters);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Debounced server-side search
  useEffect(() => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = setTimeout(() => {
      const next = { ...filtersRef.current, page: 1, search: searchInput.trim() };
      set_all_filters(next);
      GetAgencyList(next);
    }, 400);
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    };
  }, [searchInput]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Switch Account (admin impersonation) ─────────────────────────────────
  const SetUserInformation = (ctx: any, response: any) => {
    const { token: adminToken } = getAuthToken();
    const adminData = localStorage.getItem("user_data");
    const data = { token: adminToken, user_data: adminData };
    ctx?.updateCommonGlobalVal({
      admin_data: JSON.stringify(data),
      isAdmin: 1,
      user_data: JSON.stringify(response?.user_data),
      user_type: response?.user_data?.user_type,
      primary_marketplace: response?.user_data?.default_marketplace || null,
      selected_sub_user: response?.user_data?.sub_user?.name || null,
    });
    localStorage.setItem("admin_data", JSON.stringify(data));
    localStorage.setItem("isAdmin", "1");
    localStorage.setItem(
      "primary_marketplace",
      response?.user_data?.default_marketplace || null
    );
    localStorage.setItem("user_data", JSON.stringify(response?.user_data));
    setAuthToken(response?.auth_token);
    localStorage.setItem("user_type", response?.user_data?.user_type);
    setSubUserToken(response?.user_data?.sub_user?.auth_token);
    localStorage.setItem(
      "selected_sub_user",
      response?.user_data?.sub_user?.name || null
    );
    sessionStorage.setItem("onboarding_credentials_ok", "1");
  };

  const GetSubUserList = async () => {
    localStorage.setItem("token_type", "main_token");
    const response = await MakeApiCall("user/get-all-sub-user", "get", null, true);
    if (response?.status) {
      localStorage.setItem("token_type", "");
      if ((response?.data as any[])?.length > 0) {
        localStorage.setItem("sub_user_list", JSON.stringify(response?.data));
        contextValue?.updateCommonUserListVal({
          user_list: JSON.stringify(response?.data),
        });
      } else {
        localStorage.removeItem("sub_user_list");
      }
    }
    // Agencies have no dashboard of their own — land on their client list.
    navigate("/user-accounts");
  };

  const SwitchAccount = async (id: number) => {
    const response = await MakeApiCall(`user/switch-user/${id}`, "get", null, true);
    message.destroy();
    setIsSwitching(false);
    if (response?.status) {
      SetUserInformation(contextValue, response?.data);
      if ((response?.data as any)?.user_data?.user_type == 2) {
        GetSubUserList();
      } else {
        navigate("/dashboard");
      }
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  // ── Active/Inactive toggle ────────────────────────────────────────────────
  const ToggleStatus = async (agency: any, nextActive: boolean) => {
    setStatusBusyId(agency?.id);
    const response = await MakeApiCall(
      `user/${agency?.id}`,
      "post",
      { stripe_status: nextActive ? "active" : "inactive", user_type: "2" },
      true
    );
    setStatusBusyId(null);
    if (response?.status) {
      DisplayNotification(
        "success",
        "Saved",
        nextActive ? "Agency activated." : "Agency deactivated."
      );
      GetAgencyList(filtersRef.current);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const DeleteAgency = async (id: number) => {
    const response = await MakeApiCall(`user/${id}`, "delete", null, true);
    if (response?.status) {
      message.destroy();
      DisplayNotification("success", "Success", response?.message);
      GetAgencyList(filtersRef.current);
    } else {
      message.destroy();
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const onPageNo = (e: number) => {
    const next = { ...filtersRef.current, page: e };
    set_all_filters(next);
    GetAgencyList(next);
  };
  const onPerPage = (e: number) => {
    const next = { ...filtersRef.current, page: 1, "per-page": e };
    set_all_filters(next);
    GetAgencyList(next);
  };

  return (
    <>
      <Wrapper>
        <div className="container-fluid" id="kt_content_container">
          <div className="row g-5 mb-5">
            <div className="col-md-6">
              <Input
                style={{ width: "280px" }}
                prefix={<i className="ki-outline ki-magnifier text-gray-800 fs-1" />}
                className="form-control form-control-solid"
                placeholder="Search agency name / email…"
                size="large"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>
            <div className="col-md-6 text-md-end">
              <span
                className="btn fs-7 btn-primary fw-bold"
                onClick={() => {
                  set_agency_data({});
                  setIsOpenModal(true);
                }}
              >
                Add New Agency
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
                          <th className="min-w-200px">Agency</th>
                          <th className="min-w-125px text-center">Clients</th>
                          <th className="min-w-125px text-center">Status</th>
                          <th className="min-w-150px">Switch</th>
                          <th className="min-w-175px">Created</th>
                          <th className="min-w-100px text-center">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {loading ? (
                          getTableLoading(7)
                        ) : agency_list?.length > 0 ? (
                          agency_list.map((d: any, i: number) => {
                            const isActive = d?.stripe_status !== "inactive";
                            return (
                              <tr className="bg-light" key={d?.id ?? i}>
                                <td className="text-center">
                                  {(all_filters.page - 1) * all_filters["per-page"] + 1 + i}
                                </td>
                                <td>
                                  <div className="d-flex flex-column">
                                    <span className="text-gray-900 fw-bolder">
                                      {d?.name || "-"}
                                    </span>
                                    <span style={{ fontSize: "11px" }}>{d?.email || "-"}</span>
                                  </div>
                                </td>
                                <td className="text-center fw-bold">{d?.client_count ?? 0}</td>
                                <td className="text-center">
                                  <Switch
                                    checked={isActive}
                                    loading={statusBusyId === d?.id}
                                    checkedChildren="Active"
                                    unCheckedChildren="Inactive"
                                    onChange={(checked) => ToggleStatus(d, checked)}
                                  />
                                </td>
                                <td>
                                  <span
                                    className="d-flex align-items-center py-2 cursor-pointer"
                                    style={{
                                      pointerEvents: isSwitching ? "none" : "auto",
                                      opacity: isSwitching ? 0.5 : 1,
                                    }}
                                    onClick={() => {
                                      setIsSwitching(true);
                                      message.loading("Switching…", 0);
                                      SwitchAccount(d?.id);
                                    }}
                                  >
                                    <i className="ki-duotone ki-fasten fs-1 text-primary">
                                      <span className="path1" />
                                      <span className="path2" />
                                      <span className="path3" />
                                    </i>
                                    <span className="fw-bold text-gray-900 ms-2">
                                      Switch Account
                                    </span>
                                  </span>
                                </td>
                                <td>
                                  {d?.created_at
                                    ? moment(new Date(d.created_at * 1000)).format("MMM D, YYYY")
                                    : "-"}
                                </td>
                                <td>
                                  <div className="d-flex flex-shrink-0 justify-content-center">
                                    <span
                                      className="btn btn-icon bg-light btn-active-color-success btn-sm me-2"
                                      onClick={() => {
                                        set_agency_data(d);
                                        setIsOpenModal(true);
                                      }}
                                    >
                                      <i className="ki-outline ki-pencil fs-2 text-success" />
                                    </span>
                                    <Popconfirm
                                      title="Delete Agency"
                                      description="Are you sure to delete this agency?"
                                      onConfirm={() => DeleteAgency(d?.id)}
                                      okText="Yes"
                                      cancelText="No"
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
      </Wrapper>

      {isOpenModal && (
        <AddAgency
          show={isOpenModal}
          data={agency_data}
          onHide={() => {
            setIsOpenModal(false);
            set_agency_data({});
          }}
          onSuccess={() => GetAgencyList(filtersRef.current)}
        />
      )}
    </>
  );
};

export default ManageAgencies;
