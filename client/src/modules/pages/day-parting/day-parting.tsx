import React, { useContext, useEffect, useState } from "react";
import DaypartingConfiguration from "./lib/table-config";
import {
  ConvertParams,
  DefaultPerPage,
  DisplayNotification,
  GetMarketplaceDropdown,
  getPreferredMarketplaceId,
  GetMarketplaceList,
  safeJsonParse,
} from "../../../config";
import { MakeApiCall } from "../../../apis/make-api-call";
import { Select, Switch, Tag, Tooltip } from "antd";
import NoDataTable from "../../../component/no-data-table";
import EsfTable from "../../../component/esf-table";
import { GlobalContext } from "../../../commonContext";
import CampaignModal from "./lib/campaign-modal";
import Pagination from "../../../component/esf-table/lib/pagination";
import { Icon } from "@iconify/react/dist/iconify.js";
import ActionLogModal from "./lib/action-log-modal";
import { canLoadPageData } from "../../../core/auth/subscriptionAccess";

const Dayparting = () => {
  const contextValue = useContext(GlobalContext);
  const isAgency = contextValue?.data?.user_type == 2;
  const [isOpenDaypartingConfig, setIsOpenDaypartingConfig] = useState(false);
  const [loading, setLoading] = useState(true);
  const [list, setList] = useState([]);
  const [updateData, setUpdateData] = useState({});
  const [flag, setFlag] = useState("create");
  const [selectedCampaign, setSelectedCampaign] = useState([]);
  const [campaignView, setCampaignView] = useState(false);
  const [allCampaign, setAllCampaign] = useState([]);
  const [totalPage, setTotalPage] = useState(1);
  const [selected_marketplace, set_selected_marketplace] = useState(null);
  const [marketplace_list, set_marketplace_list] = useState([]);
  const [currency_list, set_currency_list] = useState({});
  const [selected_currency_sign, set_selected_currency_sign] = useState("");
  const [selectedDaypartingId, setSelectedDaypartingId] = useState({});
  const [isOpenActionLogModel, setIsOpenActionLogModel] = useState(false);

  /**
   * Opens one schedule's log straight from the Autopilot history's "Details" button.
   *
   * Runs once, before the schedule list has loaded, because the modal fetches its own rows
   * from the id alone — waiting for the table would mean a visible gap, and would break the
   * link for a schedule that has since been removed from it.
   */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("logs") !== "1") return;
    const scheduleId = Number(params.get("rule"));
    params.delete("logs");
    params.delete("rule");
    params.delete("start");
    const qs = params.toString();
    window.history.replaceState({}, "", window.location.pathname + (qs ? `?${qs}` : ""));
    if (!Number.isFinite(scheduleId) || scheduleId <= 0) return;
    setSelectedDaypartingId(scheduleId as never);
    setIsOpenActionLogModel(true);
  }, []);
  const [allowApi, setAllowApi] = useState(false);

  const [all_filters, set_all_filters] = useState({
    page: 1,
    "per-page": DefaultPerPage,
    marketplace_id: null,
  });

  useEffect(() => {
    localStorage.setItem("token_type", "");
    const userDataRaw = localStorage.getItem("user_data");
    const userData = safeJsonParse(userDataRaw);
    const stripeStatus = userData?.stripe_status;
    const isAllowed = canLoadPageData(stripeStatus);

    setAllowApi(isAllowed);
    if (!isAllowed) {
      setLoading(false);
      return; // Do not call any API on this page
    }
    if (isAllowed) {
      if (isAgency) {
        // Agency — show broadcast configuration UI (no tenant DB campaigns needed)
        setLoading(false);
      } else {
        GetMarketplace();
      }
    }
  }, [contextValue?.data?.selected_sub_user]);

  const GetMarketplace = async () => {
    const marketplace = await GetMarketplaceDropdown();
    if (marketplace?.marketplace_list?.length > 0) {
      set_marketplace_list(marketplace?.marketplace_list);
      set_selected_marketplace(
        getPreferredMarketplaceId(marketplace?.marketplace_list)
      );
      set_currency_list(marketplace?.currency_list);
      set_selected_currency_sign(
        marketplace?.currency_list[
          getPreferredMarketplaceId(marketplace?.marketplace_list)
        ]
      );
      set_all_filters({
        ...all_filters,
        marketplace_id: getPreferredMarketplaceId(marketplace?.marketplace_list),
      });
      // GetAllCampaign(getPreferredMarketplaceId(marketplace?.marketplace_list));
      GetDaypartingList({
        ...all_filters,
        marketplace_id: getPreferredMarketplaceId(marketplace?.marketplace_list),
      });
    } else {
      setLoading(false);
    }
  };

  const GetDaypartingList = async (filters) => {
    const response = await MakeApiCall(
      `advertising/day-parting${ConvertParams(filters)}`,
      `GET`,
      null,
      true
    );
    if (response?.status) {
      setLoading(false);
      // Backend returns { success, message, data: [...] } — not { records, pagination }
      const rows = response?.data?.data ?? response?.data?.records ?? [];
      setList(rows);
      setTotalPage(rows.length);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  // const GetAllCampaign = async (marketplace_id) => {
  //   const response = await MakeApiCall(
  //     `advertising/get-all-campaigns?state=ENABLED&marketplace_id=${marketplace_id}`,
  //     `GET`,
  //     null,
  //     true
  //   );
  //   if (response?.status) {
  //     setAllCampaign(response?.data);
  //   } else {
  //     DisplayNotification("error", "Error", response?.message);
  //   }
  // };

  const UpdateDaypartingStatus = async (dayStatus, id) => {
    const response = await MakeApiCall(
      `advertising/day-parting/${id}`,
      `PUT`,
      { status: dayStatus },
      true
    );
    if (response?.status) {
      setLoading(true);
      GetDaypartingList(all_filters);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const columns = [
    {
      title: "Profile Name",
      dataIndex: "name",
      key: "name",
      render: (text, record) => (
        <div className="d-flex align-items-center gap-2">
          <label className="fw-bold ">{text}</label>
          {record?.source === "autopilot" && (
            <Tooltip title="Created and kept up to date by Autopilot from your hourly performance data.">
              <Tag color="purple">Autopilot</Tag>
            </Tooltip>
          )}
        </div>
      ),
    },
    {
      title: "Campaigns",
      dataIndex: "campaign_list",
      key: "campaign_list",
      render: (text) => (
        <div className="d-flex align-items-center">
          {" "}
          <label className="fw-bold me-2 ">{text?.length}</label>
          <span
            className="btn btn-icon bg-light btn-active-color-primary btn-sm"
            onClick={() => {
              setSelectedCampaign(text);
              setCampaignView(true);
            }}
          >
            <i className="ki-outline ki-eye fs-2 text-primary" />
          </span>
        </div>
      ),
    },
    {
      title: "Status",
      render: (text) => (
        <div>
          <Switch
            size="small"
            checked={text?.status == 1 ? true : false}
            onChange={(e) => {
              console.log(e, "-e");
              const dayStatus = e ? 1 : 0;
              UpdateDaypartingStatus(dayStatus, text?.id);
              setList((prev) => {
                return prev.map((item) => {
                  if (item?.id === text?.id) {
                    return {
                      ...item,
                      status: text?.status == 1 ? 0 : 1,
                    };
                  }
                  return item;
                });
              });
            }}
          />
        </div>
      ),
    },

    {
      title: "Action Logs",
      render: (text) => (
        <span
          onClick={() => {
            setSelectedDaypartingId({
              name: text?.name,
              id: text?.id,
            });
            setIsOpenActionLogModel(true);
          }}
        >
          <Icon icon="mdi:clock-outline" style={{ color: "#fff" }} width={18} />
        </span>
      ),
    },
    {
      title: "Action",
      key: "action",
      render: (text, record) => (
        <div className="d-flex">
          {record?.source === "autopilot" ? (
            <Tooltip title="Managed by Autopilot, turn off day-parting in Autopilot settings to edit it by hand.">
              <span className="btn btn-icon bg-light btn-sm me-2 opacity-50" style={{ cursor: "not-allowed" }}>
                <i className="ki-outline ki-pencil fs-2 text-muted" />
              </span>
            </Tooltip>
          ) : (
            <span
              className="btn btn-icon bg-light btn-active-color-success btn-sm me-2"
              onClick={() => {
                setUpdateData(record);
                setFlag("update");
                setIsOpenDaypartingConfig(true);
              }}
            >
              <i className="ki-outline ki-pencil fs-2 text-success" />
            </span>
          )}
          <span
            className="btn btn-icon bg-light btn-active-color-primary btn-sm me-2"
            onClick={() => {
              setUpdateData(record);
              setFlag("view");
              setIsOpenDaypartingConfig(true);
            }}
          >
            <i className="ki-outline ki-eye fs-2 text-primary" />
          </span>
          <span
            className="btn btn-icon bg-light btn-active-color-primary btn-sm"
            onClick={() => {
              setUpdateData(record);
              setFlag("clone");
              setIsOpenDaypartingConfig(true);
            }}
          >
            <i className="fas fa-copy text-gray-700 fs-3" />
          </span>
        </div>
      ),
    },
  ];

  const onPageNo = (e) => {
    set_all_filters({ ...all_filters, page: e });
    setLoading(true);
    const apiObj = {
      ...all_filters,
      page: e,
      "per-page": all_filters?.["per-page"],
    };
    GetDaypartingList(apiObj);
  };

  const onPerPage = (e) => {
    set_all_filters({ ...all_filters, page: 1, "per-page": e });
    setLoading(true);
    const apiObj = {
      ...all_filters,
      page: 1,
      "per-page": e,
    };
    GetDaypartingList(apiObj);
  };
  return (
    <>
      <div className="container-fluid" id="kt_content_container">
        <div className="row gy-5 g-xl-5">
          <div className="col-xxl-12">
            <div className="card card-xxl-stretch mb-5 mb-xl-8">
              <div className="card-header border-0">
                <div className="d-flex flex-stack flex-wrap gap-4">
                  <div className="position-relative">
                    <h3 class="card-title align-items-start flex-column">
                      <span class="card-label fw-bold fs-3 mb-1">
                        {isOpenDaypartingConfig && (
                          <span
                            className="btn btn-sm btn-icon btn-light-primary w-40px h-40px me-4"
                            onClick={() => {
                              setIsOpenDaypartingConfig(false);
                              setFlag("create");
                              setUpdateData({});
                            }}
                          >
                            <i className="ki-outline ki-arrow-left fs-1" />
                          </span>
                        )}{" "}
                        Day Parting
                      </span>
                    </h3>
                  </div>
                </div>
                <div className="card-toolbar">
                  <div className="position-relative me-2">
                    <Select
                      className="w-200px"
                      size="large"
                      placeholder="Select Marketplace"
                      options={GetMarketplaceList(marketplace_list)}
                      value={selected_marketplace}
                      open={false}
                      suffixIcon={null}
                      style={{ pointerEvents: 'none' }}
                    />
                  </div>
                  {!isOpenDaypartingConfig && (
                    <button
                      className="btn  fs-7 btn-primary fw-bold"
                      onClick={() => {
                        setIsOpenDaypartingConfig(true);
                      }}
                      // disabled={allCampaign?.length == 0}
                    >
                      Add Day Parting
                    </button>
                  )}
                </div>
              </div>

              <div className="card-body py-2 main-box">
                <div className="alert alert-warning py-2 px-4 mb-3 fs-7" style={{ borderRadius: 6 }}>
                  <i className="ki-outline ki-information-5 fs-5 me-2 text-warning" />
                  Only <strong>active (enabled)</strong> campaigns can be added to a Day Parting schedule. Paused campaigns will not appear in the campaign list.
                </div>
                <div className="separator separator-dashed mb-3" />
                {isOpenDaypartingConfig ? (
                  <DaypartingConfiguration
                    setIsOpenDaypartingConfig={setIsOpenDaypartingConfig}
                    flag={flag}
                    setFlag={setFlag}
                    updateData={updateData}
                    setUpdateData={setUpdateData}
                    onSuccess={() => {
                      setIsOpenDaypartingConfig(false);
                      if (!isAgency) {
                        setLoading(true);
                        GetDaypartingList(all_filters);
                      }
                    }}
                    selected_marketplace={selected_marketplace}
                    isAgencyBroadcast={isAgency}
                  />
                ) : loading ? (
                  <NoDataTable columns={columns} type="loading" />
                ) : list?.length > 0 ? (
                  <div className="table-responsive">
                    <EsfTable
                      columns={columns?.map((d) => ({
                        ...d,
                        width: d?.title?.length * 13,
                      }))}
                      sticky={{
                        offsetHeader: "10px",
                      }}
                      scroll={{
                        x: "max-content",
                        y: "calc(100vh - 300px)",
                      }}
                      fixed="top"
                      dataSource={list}
                      rowKey="key"
                      loading={loading}
                      pagination={false}
                    />{" "}
                  </div>
                ) : (
                  <>
                    <p className="text-gray-700 fs-6 mb-3">
                      Day Parting raises or lowers bids by hour of the day. Add a schedule to start.
                    </p>
                    <NoDataTable columns={columns} type="no-data" />
                  </>
                )}
                <Pagination
                  loading={loading || list?.length === 0}
                  pageSize={all_filters?.["per-page"]}
                  page={all_filters?.page}
                  totalPage={totalPage}
                  onPerPage={onPerPage}
                  onPageNo={onPageNo}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
      {campaignView && (
        <CampaignModal
          campaignList={selectedCampaign}
          show={campaignView}
          onHide={() => setCampaignView(false)}
        />
      )}

      {isOpenActionLogModel && (
        <ActionLogModal
          selectedDaypartingId={selectedDaypartingId}
          show={isOpenActionLogModel}
          onHide={() => setIsOpenActionLogModel(false)}
          currency_sign={selected_currency_sign}
        />
      )}
    </>
  );
};

export default Dayparting;
