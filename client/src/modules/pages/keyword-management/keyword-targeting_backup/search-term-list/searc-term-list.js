import { Checkbox, Input, Select, Tag } from "antd";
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

const SearcTermList = (props) => {
  const {
    enable_page,
    set_enable_page,
    selectedKeyword,
    setSelectedKeyword,
    selectedCampaign,
    selectedAdGroupList,
    isCheckAllCampaignList,
    campaign_not_used_list,
    list,
    setList,
  } = props;
  const [loading, setLoading] = useState(true);
  const [totalPage, setTotalPage] = useState(1);
  const [all_filters, set_all_filters] = useState({
    page: 1,
    "per-page": DefaultPerPage,
    search_key: "",
  });

  useEffect(() => {
    GetSearchTermList(all_filters);
  }, []);

  const GetSearchTermList = async (filters) => {
    const data = {
      marketplace_id: "ATVPDKIKX0DER",
      listing_type: isCheckAllCampaignList,
      campaign_list:
        isCheckAllCampaignList == "manual_campaign"
          ? selectedCampaign?.map((d) => {
              return {
                campaign_id: d?.selected_campaign_id,
                campaign_type: d?.campaign_type,
              };
            })
          : [],
      campaign_not_used_list: campaign_not_used_list,
    };
    const response = await MakeApiCall(
      `keyword-targeting/get-search-term`,
      `post`,
      data,
      true
    );
    if (response?.status) {
      setLoading(false);
      setList(response?.data);
      // setTotalPage(response?.data?.pagination?.totalCount);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };
  console.log(list, "-list");
  const columns = [
    {
      title: () => {
        return (
          <div className="d-flex">
            <Checkbox
              checked={
                selectedKeyword?.length == list?.length
                  ? true
                  : selectedKeyword.length > 0
                  ? false
                  : null
              }
              size="large"
              onChange={(e) => {
                if (e?.target?.checked) {
                  const newList = list?.map((d) => {
                    return { selected_id: d?.id, keyword: d?.search_term };
                  });
                  setSelectedKeyword(newList);
                } else {
                  setSelectedKeyword([]);
                }
              }}
            />
          </div>
        );
      },
      ellipsis: true,
      align: "left",
      fixed: "left",
      render: (text) => {
        return (
          <span>
            <Checkbox
              checked={
                selectedKeyword.filter((sid) => sid?.selected_id == text?.id)
                  ?.length == 1
                  ? true
                  : false
              }
              size="large"
              onChange={(e) => {
                const checkboxId = text?.id;
                setSelectedKeyword((prev) => {
                  if (e?.target?.checked) {
                    return [
                      ...prev,
                      { selected_id: checkboxId, keyword: text?.search_term },
                    ];
                  } else {
                    return prev.filter(
                      (text) => text?.selected_id !== checkboxId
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
      title: "Search Term",
      dataIndex: "search_term",
      key: "search_term",
      render: (text) => {
        return <label className="fw-bolder">{text}</label>;
      },
    },
    {
      title: "Keyword",
      dataIndex: "keyword",
      key: "keyword",
      render: (text) => {
        return <label className="fw-bolder">{text}</label>;
      },
    },
    {
      title: "Campaign Name",
      dataIndex: "campaign_name",
      key: "campaign_name",
    },
    {
      title: "Ad Group Name",
      dataIndex: "ad_group_name",
      key: "ad_group_name",
    },
    {
      title: "Keyword Type",
      dataIndex: "keyword_type",
      key: "keyword_type",
    },
    {
      title: "Match Type",
      dataIndex: "match_type",
      key: "match_type",
    },
    {
      title: "Targeting",
      dataIndex: "targeting",
      key: "targeting",
    },
    {
      title: "Campaign Status",
      dataIndex: "campaign_status",
      key: "campaign_status",
    },
    {
      title: "Campaign Budget Type",
      dataIndex: "campaign_budget_type",
      key: "campaign_budget_type",
    },
    {
      title: "Campaign Budget Amount",
      dataIndex: "campaign_budget_amount",
      key: "campaign_budget_amount",
    },
    {
      title: "Keyword Bid",
      dataIndex: "keyword_bid",
      key: "keyword_bid",
    },
    {
      title: "Campaign ID",
      dataIndex: "campaign_id",
      key: "campaign_id",
    },
    {
      title: "Marketplace",
      dataIndex: "marketplace",
      key: "marketplace",
    },
    {
      title: "Impressions",
      dataIndex: "impressions",
      key: "impressions",
    },
    {
      title: "Clicks",
      dataIndex: "clicks",
      key: "clicks",
    },
    {
      title: "Cost Per Click",
      dataIndex: "cost_per_click",
      key: "cost_per_click",
    },
    {
      title: "Click Through Rate",
      dataIndex: "click_through_rate",
      key: "click_through_rate",
    },
    {
      title: "Cost    ",
      dataIndex: "cost",
      key: "cost",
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
    GetSearchTermList(apiObj);
  };

  const onPerPage = (e) => {
    set_all_filters({ ...all_filters, page: 1, "per-page": e });
    setLoading(true);
    const apiObj = {
      ...all_filters,
      page: 1,
      "per-page": e,
    };
    GetSearchTermList(apiObj);
  };

  return (
    <>
      <div className="row">
        {/*begin::Col*/}
        <div className="col-xxl-12">
          {/*begin::Tables Widget 9*/}
          <div className="card card-xxl-stretch mb-5 mb-xl-8">
            {/*begin::Header*/}
            <div className="card-header border-0">
              <div className="d-flex flex-stack flex-wrap gap-4 p-2">
                <div className="position-relative">
                  <h3 class="card-title align-items-start flex-column">
                    <span class="card-label fw-bold fs-3 mb-1">
                      Search Term List
                    </span>
                  </h3>
                </div>
              </div>
              <div className="card-toolbar"></div>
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
                      y: "calc(100vh - 300px)",
                    }}
                    fixed="top"
                    dataSource={list}
                    rowKey="key"
                    loading={loading}
                    pagination={true}
                  />
                ) : (
                  <>
                    <NoDataTable columns={columns} type="no-data" />
                  </>
                )}
              </div>
              {/* <Pagination
                loading={loading || list?.length === 0}
                pageSize={all_filters?.["per-page"]}
                page={all_filters?.page}
                totalPage={totalPage}
                onPerPage={onPerPage}
                onPageNo={onPageNo}
              /> */}
            </div>
            {/*begin::Body*/}
          </div>
          {/*end::Tables Widget 9*/}
        </div>
        {/*end::Col*/}
      </div>
      <div className="row">
        <div className="col-12 d-flex justify-content-between">
          <div className="position-relative">
            <button
              onClick={() => {
                set_enable_page(1);
              }}
              className="btn btn-dark btn-sm"
            >
              <i className="ki-outline ki-arrow-left fs-2 pe-0 me-1" />
              <span className="fs-5">Back</span>
            </button>
          </div>
          <div className="position-relative">
            <button
              onClick={() => {
                set_enable_page(3);
              }}
              disabled={list?.length == 0 || selectedKeyword?.length == 0}
              className="btn btn-primary btn-sm"
            >
              <span className="fs-5">Continue</span>{" "}
              <i className="ki-outline ki-arrow-right fs-2 pe-0 ms-1" />
            </button>
          </div>
        </div>
      </div>
    </>
  );
};

export default SearcTermList;
