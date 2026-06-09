import React, { useEffect, useState } from "react";
import { MakeApiCall } from "../../../../apis/make-api-call";
import {
  ConvertParams,
  DefaultPerPage,
  DisplayNotification,
} from "../../../../config";
import { Input, Select, Tag } from "antd";
import NoDataTable from "../../../../component/no-data-table";
import EsfTable from "../../../../component/esf-table";
import Pagination from "../../../../component/esf-table/lib/pagination";

const Keywords = (props) => {
  const [loading, setLoading] = useState(true);
  const [totalPage, setTotalPage] = useState(1);

  const [all_filters, set_all_filters] = useState({
    page: 1,
    "per-page": DefaultPerPage,
    marketplace_id: "ATVPDKIKX0DER",
  });
  const [list, setList] = useState([]);

  useEffect(() => {
    GetKeywordList(all_filters);
  }, []);

  const GetKeywordList = async (filters) => {
    const response = await MakeApiCall(
      `advertising/keyword-targeting${ConvertParams(filters)}`,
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

  const columns = [
    {
      title: "Sr. No.",
      ellipsis: true,
      align: "left",
      fixed: "left",
      render: (text) => {
        return (
          <span>
            {(all_filters?.page - 1) * all_filters?.["per-page"] + 1 + text.key}
          </span>
        );
      },
    },
    {
      title: "Keyword ID",
      dataIndex: "keyword_id",
      key: "keyword_id",
    },
    {
      title: "Keyword",
      dataIndex: "keyword",
      key: "keyword",
    },
    // {
    //   title: "Campaign Budget Currency",
    //   dataIndex: "campaign_budget_currency_code",
    //   key: "campaign_budget_currency_code",
    // },
    {
      title: "Portfolio ID",
      dataIndex: "portfolio_id",
      key: "portfolio_id",
    },
    {
      title: "Campaign Name",
      dataIndex: "campaign_name",
      key: "campaign_name",
    },
    {
      title: "Campaign ID",
      dataIndex: "campaign_id",
      key: "campaign_id",
    },
    {
      title: "Campaign Status",
      dataIndex: "campaign_status",
      key: "campaign_status",
    },
    {
      title: "Campaign Budget Amount",
      dataIndex: "campaign_budget_amount",
      key: "campaign_budget_amount",
    },
    {
      title: "Campaign Budget Type",
      dataIndex: "campaign_budget_type",
      key: "campaign_budget_type",
    },
    {
      title: "Keyword Bid",
      dataIndex: "keyword_bid",
      key: "keyword_bid",
    },
    {
      title: "Ad Group Name",
      dataIndex: "ad_group_name",
      key: "ad_group_name",
    },
    {
      title: "Ad Group ID",
      dataIndex: "ad_group_id",
      key: "ad_group_id",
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
      title: "Ad Keyword Status",
      dataIndex: "ad_keyword_status",
      key: "ad_keyword_status",
    },
    {
      title: "Brand ID",
      dataIndex: "brand_id",
      key: "brand_id",
    },
    {
      title: "Report Date",
      dataIndex: "report_date",
      key: "report_date",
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
      title: "Cost",
      dataIndex: "cost",
      key: "cost",
    },
    {
      title: "Purchases (1 Day)",
      dataIndex: "purchases1d",
      key: "purchases1d",
    },
    {
      title: "Purchases (7 Days)",
      dataIndex: "purchases7d",
      key: "purchases7d",
    },
    {
      title: "Purchases (14 Days)",
      dataIndex: "purchases14d",
      key: "purchases14d",
    },
    {
      title: "Purchases (30 Days)",
      dataIndex: "purchases30d",
      key: "purchases30d",
    },
    {
      title: "Same SKU Purchases (1 Day)",
      dataIndex: "purchases_same_sku1d",
      key: "purchases_same_sku1d",
    },
    {
      title: "Same SKU Purchases (7 Days)",
      dataIndex: "purchases_same_sku7d",
      key: "purchases_same_sku7d",
    },
    {
      title: "Same SKU Purchases (14 Days)",
      dataIndex: "purchases_same_sku14d",
      key: "purchases_same_sku14d",
    },
    {
      title: "Same SKU Purchases (30 Days)",
      dataIndex: "purchases_same_sku30d",
      key: "purchases_same_sku30d",
    },
    {
      title: "Units Sold (1 Day)",
      dataIndex: "units_sold_clicks1d",
      key: "units_sold_clicks1d",
    },
    {
      title: "Units Sold (7 Days)",
      dataIndex: "units_sold_clicks7d",
      key: "units_sold_clicks7d",
    },
    {
      title: "Units Sold (14 Days)",
      dataIndex: "units_sold_clicks14d",
      key: "units_sold_clicks14d",
    },
    {
      title: "Units Sold (30 Days)",
      dataIndex: "units_sold_clicks30d",
      key: "units_sold_clicks30d",
    },
    {
      title: "Sales (1 Day)",
      dataIndex: "sales1d",
      key: "sales1d",
    },
    {
      title: "Sales (7 Days)",
      dataIndex: "sales7d",
      key: "sales7d",
    },
    {
      title: "Sales (14 Days)",
      dataIndex: "sales14d",
      key: "sales14d",
    },
    {
      title: "Sales (30 Days)",
      dataIndex: "sales30d",
      key: "sales30d",
    },
    {
      title: "Attributed Sales (Same SKU 1 Day)",
      dataIndex: "attributed_sales_same_sku1d",
      key: "attributed_sales_same_sku1d",
    },
    {
      title: "Attributed Sales (Same SKU 7 Days)",
      dataIndex: "attributed_sales_same_sku7d",
      key: "attributed_sales_same_sku7d",
    },
    {
      title: "Attributed Sales (Same SKU 14 Days)",
      dataIndex: "attributed_sales_same_sku14d",
      key: "attributed_sales_same_sku14d",
    },
    {
      title: "Attributed Sales (Same SKU 30 Days)",
      dataIndex: "attributed_sales_same_sku30d",
      key: "attributed_sales_same_sku30d",
    },
    {
      title: "Units Sold (Same SKU 1 Day)",
      dataIndex: "units_sold_same_sku1d",
      key: "units_sold_same_sku1d",
    },
    {
      title: "Units Sold (Same SKU 7 Days)",
      dataIndex: "units_sold_same_sku7d",
      key: "units_sold_same_sku7d",
    },
    {
      title: "Units Sold (Same SKU 14 Days)",
      dataIndex: "units_sold_same_sku14d",
      key: "units_sold_same_sku14d",
    },
    {
      title: "Units Sold (Same SKU 30 Days)",
      dataIndex: "units_sold_same_sku30d",
      key: "units_sold_same_sku30d",
    },
    {
      title: "Kindle Pages Read (14 Days)",
      dataIndex: "kindle_edition_normalized_pages_read14d",
      key: "kindle_edition_normalized_pages_read14d",
    },
    {
      title: "Kindle Royalties (14 Days)",
      dataIndex: "kindle_edition_normalized_pages_royalties_14d",
      key: "kindle_edition_normalized_pages_royalties_14d",
    },
    {
      title: "Sales (Other SKU 7 Days)",
      dataIndex: "sales_other_sku7d",
      key: "sales_other_sku7d",
    },
    {
      title: "Units Sold (Other SKU 7 Days)",
      dataIndex: "units_sold_other_sku7d",
      key: "units_sold_other_sku7d",
    },
    {
      title: "ACoS (Clicks 7 Days)",
      dataIndex: "acos_clicks7d",
      key: "acos_clicks7d",
    },
    {
      title: "ACoS (Clicks 14 Days)",
      dataIndex: "acos_clicks14d",
      key: "acos_clicks14d",
    },
    {
      title: "ROAS (Clicks 7 Days)",
      dataIndex: "roas_clicks7d",
      key: "roas_clicks7d",
    },
    {
      title: "ROAS (Clicks 14 Days)",
      dataIndex: "roas_clicks14d",
      key: "roas_clicks14d",
    },

    {
      title: "Marketplace ID",
      dataIndex: "marketplace_id",
      key: "marketplace_id",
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
    GetKeywordList(apiObj);
  };

  const onPerPage = (e) => {
    set_all_filters({ ...all_filters, page: 1, "per-page": e });
    setLoading(true);
    const apiObj = {
      ...all_filters,
      page: 1,
      "per-page": e,
    };
    GetKeywordList(apiObj);
  };

  return (
    <>
      <div className="container-fluid" id="kt_content_container">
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
                      placeholder="Search by Kewyord"
                      size="large"
                      value={all_filters?.keyword}
                      onChange={(e) => {
                        const apiObj = {
                          ...all_filters,
                          keyword: e.target.value,
                        };
                        set_all_filters(apiObj);
                      }}
                      onPressEnter={(e) => {
                        const apiObj = {
                          ...all_filters,
                          keyword: e.target.value,
                        };
                        setLoading(true);
                        GetKeywordList(apiObj);
                      }}
                    />
                  </div>
                </div>
                <div className="card-toolbar">
                  <div className="position-relative me-2">
                    {/* <Select
                      options={[
                        {
                          label: "Sponsored Product",
                          value: "SPONSORED_PRODUCTS",
                        },
                        {
                          label: "Sponsored Display",
                          value: "SPONSORED_DISPLAY",
                        },
                        { label: "Sponsored Brand", value: "SPONSORED_BRANDS" },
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
                        GetKeywordList(apiObj);
                      }}
                      placeholder="Campaign Type"
                    /> */}
                  </div>
                  <div className="position-relative me-2">
                    {/* <Select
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
                        GetKeywordList(apiObj);
                      }}
                      placeholder="Campaign Status"
                    /> */}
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
                        y: "calc(100vh - 300px)",
                      }}
                      fixed="top"
                      dataSource={list}
                      rowKey="keyword_id"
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
      </div>
    </>
  );
};

export default Keywords;
