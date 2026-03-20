import { Checkbox, Input, Select, Tag, Tooltip } from "antd";
import React, { useEffect, useState } from "react";
import { MakeApiCall } from "../../../../../apis/make-api-call";
import EsfTable from "../../../../../component/esf-table";
import Pagination from "../../../../../component/esf-table/lib/pagination";
import NoDataTable from "../../../../../component/no-data-table";
import {
  ConvertParams,
  DefaultPerPage,
  DisplayNotification,
  isNot2000SeriesYear,
} from "../../../../../config";

import { CampaignWrapper } from "../../../campaign-management/style";

const CampaignList = (props) => {
  const {
    enable_page,
    set_enable_page,
    selectedCampaign,
    setSelectedCampaign,
    isCheckAllCampaignList,
    setIsCheckAllCampaignList,
    campaign_not_used_list,
    set_campaign_not_used_list,
  } = props;
  const [loading, setLoading] = useState(true);
  const [totalPage, setTotalPage] = useState(1);

  const [all_filters, set_all_filters] = useState({
    page: 1,
    "per-page": DefaultPerPage,
    search_key: "",
    ad_type: null,
    campaign_name: "",
    state: "ENABLED",
    targeting_settings: "MANUAL",
  });
  const [list, setList] = useState([]);

  useEffect(() => {
    GetCampaignList(all_filters);
  }, []);

  const GetCampaignList = async (filters) => {
    const response = await MakeApiCall(
      `advertising/get-campaigns${ConvertParams(filters)}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      setLoading(false);
      setList(response?.data?.records);
      setTotalPage(response?.data?.pagination?.totalCount);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };
  console.log(selectedCampaign, "-selectedCampaign");

  const columns = [
    {
      title: () => {
        return (
          <div className="d-flex">
            <Checkbox
              checked={
                isCheckAllCampaignList == "all_campaign"
                  ? true
                  : selectedCampaign.length > 0
                  ? false
                  : null
              }
              size="large"
              onChange={(e) => {
                if (e?.target?.checked) {
                  const newList = list?.map((d) => {
                    return {
                      selected_campaign_id: d?.campaign_id,
                      campaign_name: d?.campaign_name,
                      campaign_type: d?.ad_type,
                    };
                  });
                  setSelectedCampaign(newList);
                  set_campaign_not_used_list([]);
                  setIsCheckAllCampaignList("all_campaign");
                } else {
                  setSelectedCampaign([]);
                  setIsCheckAllCampaignList("manual_campaign");
                }
              }}
            />
          </div>
        );
      },
      ellipsis: true,
      align: "left",
      fixed: "left",
      width: 100,
      render: (text) => {
        return (
          <span>
            <Checkbox
              checked={
                selectedCampaign.filter(
                  (a) => a?.selected_campaign_id == text?.campaign_id
                )?.length == 1
                  ? true
                  : false
              }
              size="large"
              onChange={(e) => {
                const checkboxId = text?.campaign_id;
                if (!e?.target?.checked) {
                  if (isCheckAllCampaignList == "all_campaign") {
                    set_campaign_not_used_list([
                      ...campaign_not_used_list,
                      {
                        campaign_type: text?.ad_type,
                        campaign_id: text?.campaign_id,
                      },
                    ]);
                  }
                }
                setSelectedCampaign((prev) => {
                  if (e?.target?.checked) {
                    return [
                      ...prev,
                      {
                        selected_campaign_id: checkboxId,
                        campaign_name: text?.campaign_name,
                        campaign_type: text?.ad_type,
                      },
                    ];
                  } else {
                    return prev.filter(
                      (text) => text?.selected_campaign_id !== checkboxId
                    );
                  }
                });
              }}
              className="me-3"
            />
            <span>
              {(all_filters?.page - 1) * all_filters?.["per-page"] +
                1 +
                text.key}
            </span>
          </span>
        );
      },
    },
    {
      title: "Name",
      // dataIndex: "name",
      // key: "name",
      width: 300,
      dataIndex: "campaign_name",
      key: "campaign_name",
      render: (text) => {
        return <span className="fw-bolder">{text}</span>;
      },
    },
    {
      title: "Campaign Type",
      // dataIndex: "campaignType",
      // key: "campaignType",
      dataIndex: "ad_type",
      key: "ad_type",
      render: (text) => {
        return (
          <Tag
            className="fw-bold"
            color={
              text === "SPONSORED_PRODUCTS"
                ? "gold"
                : text === "SPONSORED_DISPLAY"
                ? "green"
                : text === "SPONSORED_BRAND"
                ? "geekblue"
                : "purple"
            }
            style={{ textTransform: "capitalize" }}
            // bordered={false}
          >
            {text}
          </Tag>
        );
      },
    },
    {
      title: "Targeting Type",
      // dataIndex: "targetingType",
      // key: "targetingType",
      dataIndex: "targeting_settings",
      key: "targeting_settings",
      render: (text) => {
        return (
          <Tag
            className="fw-bolder"
            color={
              text === "MANUAL" ? "magenta" : text === "AUTO" ? "blue" : ""
            }
            style={{ textTransform: "capitalize" }}
            bordered={false}
          >
            {text}
          </Tag>
        );
      },
    },
    {
      title: "Status",
      // dataIndex: "status",
      // key: "status",
      dataIndex: "state",
      key: "state",
      render: (text, _) => {
        return (
          <>
            {" "}
            <Tag
              className="fw-bolder"
              color={
                text === "Proposal"
                  ? "blue"
                  : text === "ENABLED"
                  ? "green"
                  : text === "PAUSED"
                  ? "orange"
                  : text === "COMPLETED"
                  ? "purple"
                  : "error"
              }
            >
              {text}
            </Tag>
          </>
        );
      },
    },
    {
      title: "Budget Type",
      // dataIndex: "budgetType",
      // key: "budgetType",
      dataIndex: "budget_type",
      key: "budget_type",
    },
    {
      title: "Start Date",
      dataIndex: "start_date",
      key: "start_date",
      // dataIndex: "startDate",
      // key: "startDate",
    },
    {
      title: "End Date  ",
      // dataIndex: "endDate",
      // key: "endDate",
      dataIndex: "end_date",
      key: "end_date",
      render: (text) => {
        const year = isNot2000SeriesYear(text);
        return <label>{year ? "No End Date" : text}</label>;
      },
    },
    {
      title: "Total Budget",
      // dataIndex: "totalBudget",
      // key: "totalBudget",
      dataIndex: "budget_amount",
      key: "budget_amount",
      render: (text) => {
        return <span className="">${text}</span>;
      },
    },
    // {
    //   title: "Daily Budget",
    //   // dataIndex: "dailyBudget",
    //   // key: "dailyBudget",
    //   dataIndex: "daily_limit",
    //   key: "daily_limit",
    //   render: (text) => {
    //     return <span className="">${text}</span>;
    //   },
    // },

    {
      title: "Campaign ID",
      // dataIndex: "campaignId",
      // key: "campaignId",
      dataIndex: "campaign_id",
      key: "campaign_id",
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
    GetCampaignList(apiObj);
  };

  const onPerPage = (e) => {
    set_all_filters({ ...all_filters, page: 1, "per-page": e });
    setLoading(true);
    const apiObj = {
      ...all_filters,
      page: 1,
      "per-page": e,
    };
    GetCampaignList(apiObj);
  };

  return (
    <CampaignWrapper>
      <div className="row">
        {/*begin::Col*/}
        <div className="col-xxl-12">
          {/*begin::Tables Widget 9*/}
          <div className="card card-xxl-stretch mb-5 mb-xl-8">
            {/*begin::Header*/}
            <div className="card-header border-0">
              <div className="d-flex flex-stack flex-wrap gap-4 p-2">
                <div className="position-relative me-2">
                  <Input
                    style={{ width: "250px" }}
                    prefix={
                      <i class="ki-outline ki-magnifier text-gray-800 fs-1"></i>
                    }
                    placeholder="Search by Campaign name"
                    size="large"
                    value={all_filters?.campaign_name}
                    onChange={(e) => {
                      const apiObj = {
                        ...all_filters,
                        campaign_name: e.target.value,
                      };
                      set_all_filters(apiObj);
                    }}
                    onPressEnter={(e) => {
                      const apiObj = {
                        ...all_filters,
                        campaign_name: e.target.value,
                      };
                      setLoading(true);
                      GetCampaignList(apiObj);
                    }}
                  />
                </div>
              </div>
              <div className="card-toolbar">
                <div className="position-relative me-2">
                  <Select
                    options={[
                      {
                        label: "Sponsored Product",
                        value: "SPONSORED_PRODUCTS",
                      },
                      {
                        label: "Sponsored Display",
                        value: "SPONSORED_DISPLAY",
                      },
                      { label: "Sponsored Brand", value: "SPONSORED_BRAND" },
                      { label: "Sponsored TV", value: "SPONSORED_TV" },
                    ]}
                    className="w-200px"
                    size="large"
                    allowClear
                    value={all_filters?.ad_type}
                    onChange={(e) => {
                      const apiObj = {
                        ...all_filters,
                        page: 1,
                        "per-page": DefaultPerPage,
                        ad_type: e,
                      };
                      setLoading(true);
                      set_all_filters(apiObj);
                      GetCampaignList(apiObj);
                    }}
                    placeholder="Campaign Type"
                  />
                </div>
                <div className="position-relative me-2">
                  <Select
                    options={[
                      { label: "PAUSED", value: "PAUSED" },
                      { label: "ENABLED", value: "ENABLED" },
                    ]}
                    className="w-200px"
                    size="large"
                    allowClear
                    value={all_filters?.state}
                    onChange={(e) => {
                      const apiObj = {
                        ...all_filters,
                        page: 1,
                        "per-page": DefaultPerPage,
                        state: e,
                      };
                      setLoading(true);
                      set_all_filters(apiObj);
                      GetCampaignList(apiObj);
                    }}
                    placeholder="Campaign Status"
                  />
                </div>
              </div>
            </div>
            {/*end::Header*/}
            {/*begin::Body*/}
            <div className="card-body py-2">
              {/*begin::Table container*/}
              <div className="table-responsive">
                {loading ? (
                  <NoDataTable columns={columns} type="loading" />
                ) : list?.length > 0 ? (
                  <EsfTable
                    columns={columns?.map((d) => ({
                      ...d,
                      width:
                        d?.title === "Name"
                          ? 300
                          : d?.title === "Status"
                          ? 160
                          : d?.title?.length * 13,
                    }))}
                    sticky={{
                      offsetHeader: "10px",
                    }}
                    scroll={{
                      x: "max-content",
                      y: "calc(100vh - 370px)",
                    }}
                    fixed="top"
                    dataSource={list}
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
                loading={loading || list?.length === 0}
                pageSize={all_filters?.["per-page"]}
                page={all_filters?.page}
                totalPage={totalPage}
                onPerPage={onPerPage}
                onPageNo={onPageNo}
              />
            </div>
            {/*begin::Body*/}
          </div>
          {/*end::Tables Widget 9*/}
        </div>
        {/*end::Col*/}
      </div>
      <div className="row">
        <div className="col-12 text-end">
          <div className="position-relative">
            <button
              onClick={() => {
                set_enable_page(2);
              }}
              className="btn btn-primary btn-sm"
              disabled={selectedCampaign?.length == 0}
            >
              <span className="fs-5">Continue</span>
              <i className="ki-outline ki-arrow-right fs-2 pe-0 ms-1" />
            </button>
          </div>
        </div>
      </div>
    </CampaignWrapper>
  );
};

export default CampaignList;
