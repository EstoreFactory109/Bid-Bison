import { Input, Popconfirm, message } from "antd";
import moment from "moment";
import React, { useContext, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../../apis/make-api-call";
import { GlobalContext } from "../../../commonContext";
import NoData from "../../../component/no-data";
import Pagination from "../../../component/esf-table/lib/pagination";
import {
  PhotoUrl,
  DefaultPerPage,
  DisplayNotification,
  getTableLoading,
  safeJsonParse,
} from "../../../config";
import {
  getAuthToken,
  setAuthToken,
  setSubUserToken,
} from "../../../core/auth/tokenStorage";
import { formatSales30d } from "../../../utils/format";
import AddUserAccount from "./lib/add-user-account";

const UserAccounts = () => {
  const contextValue = useContext(GlobalContext);
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [isOpenUserModal, setIsOpenUserModal] = useState(false);
  const [user_list, set_user_list] = useState([]);
  const [user_data, set_user_data] = useState({});
  const [loginBusyId, setLoginBusyId] = useState(null);
  const [totalCount, setTotalCount] = useState(0);
  const agencyId = safeJsonParse(contextValue?.data?.user_data)?.id;
  const [all_filters, set_all_filters] = useState({
    page: 1,
    "per-page": DefaultPerPage,
    search: "",
    user_type: 4,
    parent: agencyId,
  });

  useEffect(() => {
    GetUserList(all_filters);
  }, []);

  const GetUserList = async (filters) => {
    localStorage.setItem("token_type", "main_token");
    setLoading(true);
    const response = await MakeApiCall(
      `user/get-all-sub-user?search=${filters?.search}&page=${filters?.page}&per_page=${filters?.["per-page"]}`,
      `get`,
      null,
      true
    );
    localStorage.setItem("token_type", "");
    if (response?.status) {
      setLoading(false);
      set_user_list(response?.data?.records ?? []);
      setTotalCount(response?.data?.pagination?.totalCount ?? 0);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const onPageNo = (e) => {
    const apiObj = { ...all_filters, page: e };
    set_all_filters(apiObj);
    GetUserList(apiObj);
  };

  const onPerPage = (e) => {
    const apiObj = { ...all_filters, page: 1, "per-page": e };
    set_all_filters(apiObj);
    GetUserList(apiObj);
  };

  const DeleteUser = async (id) => {
    localStorage.setItem("token_type", "main_token");
    const response = await MakeApiCall(
      `user/agency/client/${id}`,
      `delete`,
      null,
      true
    );
    localStorage.setItem("token_type", "");
    if (response?.status) {
      setLoading(true);
      GetUserList(all_filters);
      message.destroy();
      DisplayNotification("success", "Success", response?.message);
    } else {
      message.destroy();
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const GetSubUserList = async () => {
    localStorage.setItem("token_type", "main_token");
    const response = await MakeApiCall(
      `user/get-all-sub-user`,
      `get`,
      null,
      true
    );
    localStorage.setItem("token_type", "");
    if (response?.status) {
      localStorage.setItem("sub_user_list", JSON.stringify(response?.data));
      contextValue?.updateCommonUserListVal({
        user_list: JSON.stringify(response?.data),
      });
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  // Fully "log in" to a client — like the admin's Switch Account. The API returns
  // the client's own token + full profile; we stash the agency session so the
  // header's "Back to agency" button can restore it, then switch the whole
  // session to the client (user_type 3 → the normal product app).
  const LoginToClient = async (id) => {
    setLoginBusyId(id);
    // Ensure the agency's OWN (main) token is used for this call and captured.
    localStorage.setItem("token_type", "main_token");
    const { token: agencyToken } = getAuthToken();
    const agencyUserData = localStorage.getItem("user_data");

    const response = await MakeApiCall(
      `user/agency/login-as/${id}`,
      `get`,
      null,
      true
    );
    setLoginBusyId(null);
    if (response?.status) {
      const clientData = (response?.data as any)?.user_data;
      const clientToken = (response?.data as any)?.auth_token;

      // Remember the agency session so we can come back.
      localStorage.setItem(
        "agency_parent_data",
        JSON.stringify({ token: agencyToken, user_data: agencyUserData })
      );

      // Switch the session fully into the client.
      setAuthToken(clientToken);
      setSubUserToken(null);
      localStorage.setItem("token_type", "");
      localStorage.setItem("user_data", JSON.stringify(clientData));
      localStorage.setItem("user_type", String(clientData?.user_type ?? 3));
      localStorage.setItem(
        "primary_marketplace",
        clientData?.default_marketplace || ""
      );
      localStorage.removeItem("selected_sub_user");
      sessionStorage.setItem("onboarding_credentials_ok", "1");
      contextValue?.updateCommonGlobalVal({
        user_data: JSON.stringify(clientData),
        user_type: clientData?.user_type ?? 3,
        primary_marketplace: clientData?.default_marketplace || null,
        selected_sub_user: null,
      });
      message.destroy();
      DisplayNotification("success", "Success", "Logged into client account.");
      navigate("/dashboard");
    } else {
      localStorage.setItem("token_type", "");
      message.destroy();
      DisplayNotification("error", "Error", response?.message);
    }
  };

  return (
    <>
      <div className="container-fluid" id="kt_content_container">
        <div className="row g-5 mb-7">
          <div className="col-md-6">
            <div className="position-relative mr-4">
              <Input
                style={{ width: "250px" }}
                prefix={
                  <i className="ki-outline ki-magnifier text-gray-800 fs-1"></i>
                }
                placeholder="Search by name"
                size="large"
                value={all_filters?.search}
                onChange={(e) => {
                  set_all_filters({
                    ...all_filters,
                    search: e.target.value,
                  });
                }}
                onPressEnter={(e) => {
                  const apiObj = {
                    ...all_filters,
                    page: 1,
                    search: e.target.value,
                  };
                  set_all_filters(apiObj);
                  GetUserList(apiObj);
                }}
              />
            </div>
          </div>
          <div className="col-md-6 text-md-end">
            <div className="d-flex justify-content-end">
              <span
                className="btn fs-7 btn-primary fw-bold"
                onClick={() => {
                  set_user_data({});
                  setIsOpenUserModal(true);
                }}
              >
                Add New Client
              </span>
            </div>
          </div>
        </div>
        <div className="row gy-5 g-xl-5">
          <div className="col-xxl-12">
            <div className="card card-xxl-stretch mb-5 mb-xl-8 ">
              <div className="card-header ">
                <h3 className="card-title align-items-start flex-column">
                  <span className="card-label fw-bold fs-3 mb-1"></span>
                  <span className="text-muted mt-1 fw-semibold fs-7"></span>
                </h3>
                <div className="card-toolbar"></div>
              </div>

              <div className="card-body py-2">
                <div className="main-box clearfix">
                  <div className="table-responsive">
                    <table className="table align-middle table-row-dashed  table-row-gray-300 gy-4 gs-4 gx-4 border-top-d">
                      <thead>
                        <tr className="fw-bolder text-dark bg-white">
                          <th className="min-w-75px text-center">#</th>
                          <th className="min-w-200px">Name</th>
                          <th className="min-w-125px">User Type</th>
                          <th className="min-w-125px text-end">Sales (30d)</th>
                          <th className="min-w-100px text-end">Products</th>
                          <th className="min-w-175px">Created at</th>
                          <th className="min-w-175px">Updated at</th>
                          <th className="min-w-200px text-center">Action</th>
                        </tr>
                      </thead>

                      <tbody>
                        {loading ? (
                          getTableLoading(8)
                        ) : user_list?.length > 0 ? (
                          user_list?.map((d, i) => {
                            return (
                              <tr className="bg-light" key={d?.id ?? i}>
                                <td className="bdr-left-user">
                                  {(all_filters?.page - 1) *
                                    all_filters?.["per-page"] +
                                    1 +
                                    i}
                                </td>
                                <td>
                                  <div className="d-flex align-items-center">
                                    <div className="symbol symbol-circle symbol-50px overflow-hidden me-3">
                                      {d?.photo ? (
                                        <img
                                          src={`${PhotoUrl}${d?.photo}`}
                                          alt=""
                                        />
                                      ) : (
                                        <div
                                          style={{
                                            height: "50px",
                                            width: "50px",
                                            background: "#E5484D",
                                            borderRadius: "30px",
                                            color: "rgb(255, 255, 255)",
                                            fontWeight: "500",
                                            fontSize: "22px",
                                            boxShadow:
                                              "#a39797 0px -50px 36px -28px inset",
                                          }}
                                          className="d-flex justify-content-center align-items-center"
                                        >
                                          <span
                                            style={{
                                              textTransform: "uppercase",
                                            }}
                                          >
                                            {d?.name?.charAt(0)}
                                          </span>
                                        </div>
                                      )}
                                    </div>
                                    <div className="d-flex flex-column">
                                      <span className="text-primary mb-1 fw-bolder gotham_black">
                                        {d?.name || "-"}
                                      </span>
                                    </div>
                                  </div>
                                </td>
                                <td>
                                  {d?.user_type == 3 ? "Seller" : "User" || "-"}
                                </td>
                                {/* The sales-snapshot figures (refreshed every few hours): the client's
                                    highest-selling marketplace; "-" until it has an Amazon connection. */}
                                <td
                                  className="text-end fw-bold"
                                  title={d?.sales_snapshot_at ? `Last 30 days, updated ${moment(d.sales_snapshot_at * 1000).fromNow()}` : undefined}
                                >
                                  {formatSales30d(d)}
                                </td>
                                <td className="text-end">
                                  {d?.products_count == null ? "-" : Number(d.products_count).toLocaleString()}
                                </td>
                                <td>
                                  {moment(
                                    new Date(d?.created_at * 1000)
                                  ).format("MMM DD, YYYY hh:mm A")}
                                </td>
                                <td>
                                  {moment(
                                    new Date(d?.updated_at * 1000)
                                  ).format("MMM DD, YYYY hh:mm A")}
                                </td>
                                <td>
                                  <div className="d-flex flex-shrink-0 justify-content-center align-items-center">
                                    <span
                                      className="btn btn-sm btn-light-primary fw-bold me-2"
                                      style={{
                                        pointerEvents:
                                          loginBusyId === d?.id ? "none" : "auto",
                                        opacity: loginBusyId === d?.id ? 0.5 : 1,
                                      }}
                                      onClick={() => LoginToClient(d?.id)}
                                    >
                                      <i className="ki-duotone ki-entrance-right fs-3 me-1">
                                        <span className="path1" />
                                        <span className="path2" />
                                      </i>
                                      Login
                                    </span>
                                    <span
                                      className="btn btn-icon bg-light btn-active-color-success btn-sm me-2"
                                      onClick={() => {
                                        set_user_data(d);
                                        setIsOpenUserModal(true);
                                      }}
                                    >
                                      <i className="ki-outline ki-pencil fs-2 text-success" />
                                    </span>
                                    <Popconfirm
                                      title="Delete Client"
                                      description="Are you sure to delete this client?"
                                      onConfirm={() => {
                                        DeleteUser(d?.id);
                                      }}
                                      onCancel={() => {}}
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
                          <></>
                        )}
                      </tbody>
                    </table>{" "}
                    {!loading && user_list?.length == 0 ? (
                      <NoData type="new" />
                    ) : (
                      ""
                    )}
                  </div>
                  <Pagination
                    loading={loading}
                    pageSize={all_filters?.["per-page"]}
                    page={all_filters?.page}
                    totalPage={totalCount}
                    onPerPage={onPerPage}
                    onPageNo={onPageNo}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {isOpenUserModal && (
        <AddUserAccount
          show={isOpenUserModal}
          onHide={() => {
            setIsOpenUserModal(false);
          }}
          data={user_data}
          parent={agencyId}
          onSuccess={() => {
            GetUserList(all_filters);
            GetSubUserList();
          }}
        />
      )}
    </>
  );
};

export default UserAccounts;
