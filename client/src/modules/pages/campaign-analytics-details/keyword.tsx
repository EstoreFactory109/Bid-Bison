import React, { useState } from "react";
import dayjs from "dayjs";
import {
  DateFormat,
  DefaultPerPage,
  GetMarketplaceList,
  NumberWithCommas,
} from "../../../config";
import RangePickerESF from "../../../component/range-picker";
import AttributionToggle from "../../../component/attribution-toggle";
import { Button, Input, Popover, Select, Table, Tag } from "antd";
import NoDataTable from "../../../component/no-data-table";
import EsfTable from "../../../component/esf-table";
import Pagination from "../../../component/esf-table/lib/pagination";
import { metrics_filter } from "../../../config";
import { useReportList } from "../../../core/report/useReportList";
const KeywordList = (props) => {
  const { selctedCampaignData, isVisible, setIsVisible } = props;
  const [sum_of_products_ads, set_sum_of_products_ads] = useState({});
  const [isOpenMetricsPopover, setIsOpenMetricsPopover] = useState(false);
  const {
    loading,
    list,
    totalPage,
    filters: all_filters,
    sortFilters,
    setSortFilters,
    setSortOrderColumns,
    metricRows: metrics_filter_obj,
    setMetricRows: set_metrics_filter_obj,
    marketplaceList: marketplace_list,
    selectedMarketplace: selected_marketplace,
    currencySign: selected_currency_sign,
    applyFilters,
    onSortChange,
    applyMetrics,
    onPageNo,
    onPerPage,
  } = useReportList<any>({
    path: "targeting/keyword-list",
    initialFilters: {
      page: 1,
      "per-page": DefaultPerPage,
      marketplace_id: null,
      start_date: dayjs().subtract(30, "d"),
      end_date: dayjs().subtract(1, "d"),
    },
    initExtra: { campaign_id: selctedCampaignData?.campaign_id },
    checkSubscription: false,
    sortKey: "order_key",
    metrics: true,
    resetPerPageOnFilter: true,
    notifyErrors: false,
    onData: (data) => set_sum_of_products_ads(data?.product_ads_sum_data),
    legacyProfile: "load-only",
  });

  const columns = [
    {
      title: "Keyword Match Type",
      dataIndex: "keywordMatchType",
      key: "keywordMatchType",
      sorter: (a, b) => a.keywordMatchType.localeCompare(b.keywordMatchType),
    },
    {
      title: "Keyword State",
      dataIndex: "keywordState",
      key: "keywordState",
    },
    {
      title: "Suggested Bid",
      dataIndex: "suggestedBid",
      key: "suggestedBid",
      sorter: (a, b) => a.suggestedBid - b.suggestedBid,
      render: (text) => <span className="">{NumberWithCommas(text)}</span>,
    },

    {
      title: "Keyword Bid",
      dataIndex: "keywordBid",
      key: "keywordBid",
      sorter: (a, b) => a.keywordBid - b.keywordBid,
      render: (text) => <span className="">{NumberWithCommas(text)}</span>,
    },

    {
      title: "Active Bid",
      dataIndex: "activeBid",
      key: "activeBid",
      sorter: (a, b) => a.activeBid - b.activeBid,
      render: (text) => <span className="">{NumberWithCommas(text)}</span>,
    },

    {
      title: "Clicks",
      dataIndex: "clicks",
      key: "clicks",
      width: 100,
      render: (text) => <span className="">{NumberWithCommas(text)}</span>,
    },

    {
      title: "Cost",
      dataIndex: "cost",
      key: "cost",
      width: 200,
      render: (text) => (
        <span className="">
          {selected_currency_sign} {NumberWithCommas(text)}
        </span>
      ),
    },

    {
      title: "ACoS",
      dataIndex: "acos",
      key: "acos",
      width: 200,
      render: (text) => <span className="">{NumberWithCommas(text)}%</span>,
    },

    {
      title: "Cost-per-click (CPC)",
      dataIndex: "CPC",
      key: "CPC",
      width: 200,
      render: (text) => {
        return (
          <span>
            {selected_currency_sign} {text || "0"}
          </span>
        );
      },
    },

    {
      title: "Cost-per-mile(CPM)",
      dataIndex: "CPM",
      key: "CPM",
      width: 200,
      render: (text) => {
        return <span>{NumberWithCommas(text)}</span>;
      },
    },

    {
      title: "Click-through rate for views (CTR)",
      dataIndex: "CTR",
      key: "CTR",
      width: 200,
      render: (text) => {
        return <span>{NumberWithCommas(text)}</span>;
      },
    },

    {
      title: "Return on ad spend (ROAS)",
      dataIndex: "RoAS",
      key: "RoAS",
      width: 200,
      render: (text, record) => {
        return (
          <span>
            {/* {selected_currency_sign}  */}
            {text}
          </span>
        );
      },
    },

    {
      title: "RoAS_per",
      dataIndex: "RoAS_per",
      key: "RoAS_per",
      width: 200,
      render: (text, record) => {
        return <span>{NumberWithCommas(text)}%</span>;
      },
    },

    {
      title: "SPC",
      dataIndex: "SPC",
      key: "SPC",
      width: 200,
      render: (text, record) => {
        return <span>{NumberWithCommas(text)}%</span>;
      },
    },

    {
      title: "SPM",
      dataIndex: "SPM",
      key: "SPM",
      width: 200,
      render: (text, record) => {
        return <span>{NumberWithCommas(text)}%</span>;
      },
    },

    {
      title: "Impressions",
      dataIndex: "impressions",
      key: "impressions",
      width: 150,
      render: (text) => <span className="">{NumberWithCommas(text)}</span>,
    },

    {
      title: "Attributed Sales",
      dataIndex: "sales14d",
      key: "sales14d",
      width: 180,
      render: (text) => (
        <span className="">
          {selected_currency_sign} {NumberWithCommas(text)}
        </span>
      ),
    },
  ];

  return (
    <>
      <div className="container-fluid" id="kt_content_container">
        {/*begin::Row*/}
        <div className="row gy-5 g-xl-5">
          {/*begin::Col*/}
          <div className="col-xxl-12">
            {/*begin::Tables Widget 9*/}
            <div className="card card-xxl-stretch mb-5 mb-xl-8">
              {/*begin::Header*/}
              <div className="card-header border-0">
                <div className="d-flex flex-stack flex-wrap gap-4 p-2">
                  <div className="position-relative">
                    <h3 class="card-title align-items-start flex-column">
                      <span class="card-label fw-bold fs-3 mb-1">Keywords</span>
                    </h3>
                  </div>
                </div>
                <div className="card-toolbar">
                  <div class="d-flex flex-stack flex-wrap gap-4">
                    <AttributionToggle />
                    <div className="position-relative ">
                      <RangePickerESF
                        className="ant_common_input"
                        id="aalacart_date_picker"
                        size="large"
                        allowClear={false}
                        style={{ width: "290px" }}
                        format={DateFormat}
                        value={[all_filters?.start_date, all_filters?.end_date]}
                        getPopupContainer={(triggerNode) =>
                          triggerNode.parentNode
                        }
                        onChange={(e) => applyFilters({ start_date: e?.[0], end_date: e?.[1] })}
                      />
                    </div>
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
                    <div className="position-relative me-2">
                      <Popover
                        placement="bottom"
                        trigger="click"
                        open={isOpenMetricsPopover}
                        content={
                          <div className="">
                            {metrics_filter_obj?.map((d, index) => {
                              return (
                                <div className="mt-3 d-flex">
                                  <Select
                                    placeholder="Select Metric"
                                    allowClear
                                    options={Object.entries(
                                      metrics_filter?.attributes_dd_data
                                    )?.map((d) => {
                                      return {
                                        label: d[1],
                                        value: d[0],
                                      };
                                    })}
                                    value={d?.attribute}
                                    onChange={(e) => {
                                      set_metrics_filter_obj((prev) => {
                                        return prev?.map((d, mindex) => {
                                          if (mindex === index) {
                                            return {
                                              ...d,
                                              attribute: e,
                                            };
                                          }
                                          return d;
                                        });
                                      });
                                    }}
                                    style={{ width: "200px" }}
                                  />
                                  <Select
                                    className="ms-1"
                                    allowClear
                                    options={Object.entries(
                                      metrics_filter?.operators_dd_data
                                    )?.map((d) => {
                                      return {
                                        label: d[1],
                                        value: d[0],
                                      };
                                    })}
                                    value={d?.operator}
                                    onChange={(e) => {
                                      set_metrics_filter_obj((prev) => {
                                        return prev?.map((d, mindex) => {
                                          if (mindex === index) {
                                            return {
                                              ...d,
                                              operator: e,
                                            };
                                          }
                                          return d;
                                        });
                                      });
                                    }}
                                    style={{ width: "100px" }}
                                    placeholder="Select Condition"
                                  />
                                  <Input
                                    style={{ width: "120px" }}
                                    className="ms-1"
                                    type="number"
                                    value={d?.value}
                                    onChange={(e) => {
                                      set_metrics_filter_obj((prev) => {
                                        return prev?.map((d, mindex) => {
                                          if (mindex === index) {
                                            return {
                                              ...d,
                                              value: e.target.value,
                                            };
                                          }
                                          return d;
                                        });
                                      });
                                    }}
                                    placeholder="Enter Value"
                                  />
                                  {metrics_filter_obj?.length > 1 && (
                                    <span
                                      className="btn btn-icon btn-light-primary btn-outline w-30px h-30px position-relative border-0 cursor-pointer ms-1"
                                      onClick={() => {
                                        const deletedData =
                                          metrics_filter_obj?.filter(
                                            (d, i) => i !== index
                                          );
                                        set_metrics_filter_obj(deletedData);
                                      }}
                                    >
                                      <i className="ki-outline ki-cross fs-2" />
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                            <div className="text-center">
                              <button
                                className="btn btn-light-primary btn-sm mt-5"
                                onClick={() => {
                                  set_metrics_filter_obj([
                                    ...metrics_filter_obj,
                                    {
                                      attribute: null,
                                      operator: null,
                                      value: "",
                                    },
                                  ]);
                                }}
                              >
                                <i className="ki-outline ki-plus fs-2" />
                                Add another
                              </button>
                            </div>

                            <div className="separator separator-dashed my-2"></div>
                            <div className="d-flex justify-content-between">
                              <button
                                className="btn btn-light-danger btn-sm"
                                onClick={() => {
                                  set_metrics_filter_obj([]);
                                  setIsOpenMetricsPopover(false);
                                }}
                              >
                                {/* <i className="ki-outline ki-cross fs-2" /> */}
                                Clear all
                              </button>
                              <button
                                disabled={
                                  metrics_filter_obj.filter(
                                    (item) =>
                                      !item.attribute ||
                                      !item.operator ||
                                      !item.value
                                  )?.length > 0
                                }
                                className="btn btn-primary btn-sm"
                                onClick={() => {
                                  applyMetrics();
                                  setIsOpenMetricsPopover(false);
                                }}
                              >
                                Apply
                              </button>
                            </div>
                          </div>
                        }
                      >
                        <button
                          className="btn btn-primary btn-sm"
                          onClick={() => {
                            if (metrics_filter_obj?.length === 0) {
                              set_metrics_filter_obj([
                                { attribute: null, operator: null, value: "", },
                              ]);
                            }
                            setIsOpenMetricsPopover(true);
                          }}
                        >
                          <i className="ki-outline ki-plus fs-2" />
                          Metrics{" "}
                        </button>
                      </Popover>
                    </div>
                  </div>
                </div>
              </div>
              {/*end::Header*/}{" "}
              <div className="separator separator-dashed my-2"></div>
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
                        width: d?.title?.length * 13,
                      }))}
                      sticky={{
                        offsetHeader: "0px",
                      }}
                      scroll={{
                        x: "max-content",
                        y: "calc(100vh - 230px)",
                      }}
                      fixed="top"
                      dataSource={list}
                      rowKey="key"
                      loading={false}
                      pagination={false}
                      setSortFilters={setSortFilters}
                      sortFilters={sortFilters}
                      setSortOrderColumns={setSortOrderColumns}
                      onSortChange={(sort, _page, _size, order_key) => onSortChange(sort, order_key)}
                      summary={() => (
                        <Table.Summary fixed>
                          <Table.Summary.Row>
                            <Table.Summary.Cell index={0}>
                              <label className="fw-bold fs-5">
                                Total {totalPage} Products
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell
                              index={1}
                              colSpan={3}
                            ></Table.Summary.Cell>
                            <Table.Summary.Cell index={2}>
                              {sum_of_products_ads?.clicks}
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={3}>
                              <label className="fw-bold fs-5">
                                {selected_currency_sign}
                                {sum_of_products_ads?.spend}
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={4}>
                              <label className="fw-bold fs-5">
                                {sum_of_products_ads?.ACoS} %
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={5}>
                              <label className="fw-bold fs-5">
                                {selected_currency_sign}{" "}
                                {sum_of_products_ads?.CPC}
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={6}>
                              <label className="fw-bold fs-5">
                                {selected_currency_sign}{" "}
                                {sum_of_products_ads?.CPM}
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={7}>
                              <label className="fw-bold fs-5">
                                {selected_currency_sign}{" "}
                                {sum_of_products_ads?.CTR}
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={8}>
                              <label className="fw-bold fs-5">
                                {/* {selected_currency_sign}{" "} */}
                                {sum_of_products_ads?.RoAS}
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={9}>
                              <label className="fw-bold fs-5"></label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={10}>
                              <label className="fw-bold fs-5">
                                {sum_of_products_ads?.SPC} %
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={11}>
                              <label className="fw-bold fs-5">
                                {sum_of_products_ads?.SPM} %
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={12}>
                              <label className="fw-bold fs-5">
                                {sum_of_products_ads?.impressions}
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={13}>
                              <label className="fw-bold fs-5">
                                {selected_currency_sign}{" "}
                                {sum_of_products_ads?.sales}
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell
                              index={13}
                              colSpan={2}
                            ></Table.Summary.Cell>
                            <Table.Summary.Cell index={14}></Table.Summary.Cell>
                          </Table.Summary.Row>
                        </Table.Summary>
                      )}
                    />
                  ) : (
                    <NoDataTable columns={columns} type="no-data" />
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
        {/*end::Row*/}
      </div>
    </>
  );
};

export default KeywordList;
