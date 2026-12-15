import {
  Checkbox,
  Dropdown,
  Input,
  message,
  Popover,
  Select,
  Table,
  Tag,
} from "antd";
import dayjs from "dayjs";
import React, { useContext, useState } from "react";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { GlobalContext } from "../../../../commonContext";
import EsfTable from "../../../../component/esf-table";
import Pagination from "../../../../component/esf-table/lib/pagination";
import RangePickerESF from "../../../../component/range-picker";
import AttributionToggle from "../../../../component/attribution-toggle";
import {
  DateFormat,
  DefaultPerPage,
  DisplayNotification,
  GetMarketplaceList,
  metrics_filter,
  NumberWithCommas,
} from "../../../../config";
import TableSkeleton from "../../../../component/table-skeleton";
import ReportBulkAction from "../keyword-report/lib/report-bulk-action";
import { formatTargetingText } from "../../../../utils/targeting-text";
import { displaySearchTerm } from "../../../../utils/format";
import { useReportList } from "../../../../core/report/useReportList";

const KeywordSearchTermsReport = () => {
  const contextValue = useContext(GlobalContext);
  const [sum_of_all_data, set_sum_of_all_data] = useState<Record<string, any>>({});
  const [isOpenMetricsPopover, setIsOpenMetricsPopover] = useState(false);
  const [keywordStatus, setKeywordStatus] = useState(null);
  const [selectedKeyword, setSelectedKeyword] = useState([]);
  const [isOpenBulkOperationModal, setIsOpenBulkOperationModal] = useState();
  const [bulkOperationType, setbulkOperationType] = useState();
  const [syncLoading, setSyncLoading] = useState(false);
  const isAdmin = (contextValue as any)?.data?.isAdmin == 1;
  const {
    loading,
    setLoading,
    initialLoading,
    list,
    totalPage,
    filters: all_filters,
    setFilters: set_all_filters,
    sortFilters,
    setSortFilters,
    setSortOrderColumns,
    metricRows: metrics_filter_obj,
    setMetricRows: set_metrics_filter_obj,
    marketplaceList: marketplace_list,
    selectedMarketplace: selected_marketplace,
    currencySign: selected_currency_sign,
    applyFilters,
    changeMarketplace,
    onSortChange,
    applyMetrics,
    clearMetrics,
    refresh: refreshList,
    onPageNo,
    onPerPage,
  } = useReportList<any>({
    path: "targeting/keyword-search-term",
    cachePrefix: "keyword-search-term:",
    initialFilters: {
      page: 1,
      "per-page": DefaultPerPage,
      marketplace_id: null,
      start_date: dayjs().subtract(30, "d"),
      end_date: dayjs().subtract(1, "d"),
      campaign_type: null,
      campaign_name: null,
      campaign_status: null,
      match_type: null,
      ad_keyword_status: null,
      keyword: null,
      search_term: null,
    },
    metrics: true,
    resetPerPageOnFilter: true,
    scrollOnPage: true,
    onData: (data) => set_sum_of_all_data(data?.sum_of_column_data),
  });

  const UpdateKeywordState = async (body) => {
    message.destroy();
    message.loading("Loading", 0);
    const response = await MakeApiCall(
      "advertising/keyword-targeting/update-state",
      "put",
      body,
      true,
      false
    );
    message.destroy();
    if (response?.status && Number((response?.data as any)?.data?.failed_count ?? 0) > 0) {
      refreshList();
      DisplayNotification("warning", "Not everything was updated", response?.message);
    } else if (response?.status) {
      refreshList();
      DisplayNotification(
        "success",
        "Updated Successfully",
        "Amazon accepted the new status."
      );
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const SyncTargeting = async () => {
    setSyncLoading(true);
    const response = await MakeApiCall("targeting/sync", "post", {}, true);
    setSyncLoading(false);
    if (response?.status) {
      DisplayNotification("success", "Sync Started", "Keyword data will update in ~1 minute.");
    } else {
      DisplayNotification("error", "Sync Failed", response?.message);
    }
  };

  const columns = [
    {
      title: "#",
      ellipsis: true,
      align: "left",
      fixed: "left",
      width: 80,
      render: (text) => {
        return (
          <>
            <Checkbox
              checked={selectedKeyword.some((a) => a?.id === text?.id)}
              size="large"
              onChange={(e) => {
                setSelectedKeyword((prev) => {
                  if (e.target.checked) {
                    // Ensure the object is not already in the array before adding
                    return prev.some((item) => item.id === text.id)
                      ? prev
                      : [...prev, text];
                  } else {
                    // Remove the object from the array when unchecked
                    return prev.filter((item) => item.id !== text.id);
                  }
                });
              }}
            />
            <span className="ms-10">
              {(all_filters?.page - 1) * all_filters?.["per-page"] +
                1 +
                text?.key}
            </span>
          </>
        );
      },
    },

    {
      title: "Search Term", // Updated title
      width: 200,
      dataIndex: "search_term",
      key: "search_term",
      sortOn: true,
      render: (v) => displaySearchTerm(v),
    },
    {
      title: "Keyword", // Updated title
      dataIndex: "keyword",
      key: "keyword",
      width: 180,
      sortOn: true,
      render: (text) => <span title={text}>{formatTargetingText(text)}</span>,
    },
    {
      title: "Match Type",
      dataIndex: "match_type",
      key: "match_type",
      width: 150,
      sortOn: true,
    },
    {
      title: "Keyword Status",
      dataIndex: "ad_keyword_status",
      key: "ad_keyword_status",
      width: 200,
      sortOn: true,
      render: (text, record) => {
        return (
          <div>
            {record?.ad_keyword_status ? (
              <>
                <span>{record?.ad_keyword_status}</span>
              </>
            ) : (
              "-"
            )}
            <Popover
              title="Update Keyword Status"
              onOpenChange={() => {
                setKeywordStatus(null);
              }}
              content={
                <div className="text-center">
                  <Select
                    className="w-100"
                    options={[
                      { label: "ENABLED", value: "ENABLED" },
                      { label: "PAUSED", value: "PAUSED" },
                    ]}
                    value={keywordStatus}
                    onChange={(e) => {
                      setKeywordStatus(e);
                    }}
                  />
                  <button
                    className="btn btn-primary btn-sm mt-4"
                    onClick={() => {
                      const data = {
                        marketplace_id: selected_marketplace,
                        updates: [
                          {
                            keyword_id: record?.keyword_id,
                            state: keywordStatus,
                            campaign_type: record?.campaign_type,
                            targeting_type: record?.targeting_type,
                          },
                        ],
                      };
                      message.destroy();
                      message.loading("Loading...", 0);
                      UpdateKeywordState(data);
                    }}
                    disabled={!keywordStatus}
                  >
                    Save
                  </button>
                </div>
              }
              trigger="click"
            >
              <span>
                <i className="ki-outline ki-pencil fs-2 text-success ms-2" />
              </span>
            </Popover>
          </div>
        );
      },
    },
    // {
    //   title: "Advertising Account", // Updated title
    //   dataIndex: "advertising_account",
    //   key: "advertising_account",
    //   width: 150,
    // },
    {
      title: "Portfolio ID", // Updated title
      dataIndex: "portfolio_id",
      key: "portfolio_id",
      width: 150,
    },
    // {
    //   title: "Campaign", // Updated title
    //   dataIndex: "campaign",
    //   key: "campaign",
    //   width: 150,
    // },
    // {
    //   title: "Negative", // Updated title
    //   dataIndex: "negative",
    //   key: "negative",
    //   width: 150,
    // },
    {
      title: "Campaign Name",
      dataIndex: "campaign_name",
      key: "campaign_name",
      width: 250,
      sortOn: true,
    },
    {
      title: "Campaign Type", // Updated title
      dataIndex: "campaign_type",
      key: "campaign_type",
      width: 150,
      sortOn: true,
      render: (text) => (
        <Tag
          className="fw-bold"
          color={
            text === "SPONSORED_PRODUCTS"
              ? "gold"
              : text === "SPONSORED_DISPLAY"
              ? "green"
              : text === "SPONSORED_BRANDS"
              ? "geekblue"
              : "purple"
          }
          style={{ textTransform: "capitalize" }}
          // bordered={false}
        >
          {text}
        </Tag>
      ),
    },
    {
      title: "Campaign State",
      dataIndex: "campaign_status",
      key: "campaign_status",
      width: 180,
      sortOn: true,
    },

    {
      title: "Ad Group Name", // Updated title
      dataIndex: "ad_group_name",
      key: "ad_group_name",
      width: 150,
      sortOn: true,
    },
    {
      title: "Clicks",
      dataIndex: "clicks",
      key: "clicks",
      width: 150,
      sortOn: true,
      render: (text) => <span className="">{NumberWithCommas(text)}</span>,
    },
    {
      title: "Cost",
      dataIndex: "cost",
      key: "cost",
      width: 150,
      sortOn: true,
      render: (text) => (
        <span className="">
          {selected_currency_sign}
          {NumberWithCommas(text)}
        </span>
      ),
    },
    {
      title: "Cost-per-click (CPC)",
      dataIndex: "CPC",
      key: "CPC",
      width: 200,
      sortOn: true,
      render: (text) => {
        return (
          <span>
            {selected_currency_sign}
            {NumberWithCommas(text)}
          </span>
        );
      },
    },
    {
      title: "Cost-per-mile(CPM)",
      dataIndex: "CPM",
      key: "CPM",
      width: 200,
      sortOn: true,
      render: (text) => {
        return <span>{NumberWithCommas(text)}</span>;
      },
    },
    {
      title: "Click-through rate for views (CTR)",
      dataIndex: "CTR",
      key: "CTR",
      width: 200,
      sortOn: true,
      render: (text) => {
        return <span>{NumberWithCommas(text)}</span>;
      },
    },
    {
      title: "ACoS",
      dataIndex: "ACoS",
      key: "ACoS",
      width: 150,
      sortOn: true,
      render: (text) => <span className="">{NumberWithCommas(text)}%</span>,
    },
    {
      title: "Return on ad spend (ROAS)",
      dataIndex: "RoAS",
      key: "RoAS",
      width: 200,
      sortOn: true,
      render: (text, record) => {
        return (
          <span>
            {/* {selected_currency_sign} */}
            {NumberWithCommas(text)}
          </span>
        );
      },
    },
    {
      title: "RoAS_per",
      dataIndex: "RoAS_per",
      key: "RoAS_per",
      width: 200,
      sortOn: true,
      render: (text, record) => {
        return <span>{NumberWithCommas(text)}%</span>;
      },
    },
    {
      title: "SPC",
      dataIndex: "SPC",
      key: "SPC",
      width: 200,
      sortOn: true,
      render: (text, record) => {
        return <span>{NumberWithCommas(text)}</span>;
      },
    },
    {
      title: "SPM",
      dataIndex: "SPM",
      key: "SPM",
      width: 200,
      sortOn: true,
      render: (text, record) => {
        return <span>{NumberWithCommas(text)}</span>;
      },
    },
    {
      title: "Sales (14 Day)",
      dataIndex: "sales14d",
      key: "sales14d",
      width: 150,
      sortOn: true,
      render: (text) => (
        <span className="">
          {selected_currency_sign}
          {NumberWithCommas(text)}
        </span>
      ),
    },
  ];

  const items = [
    {
      key: "1",
      label: (
        <span
          onClick={() => {
            setIsOpenBulkOperationModal(true);
            setbulkOperationType("status");
          }}
        >
          Update Status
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
                <div className="card-toolbar">
                  <div className="d-flex flex-wrap gap-4">
                    <div className="position-relative">
                      <Input
                        prefix={
                          <i className="ki-outline ki-magnifier text-gray-800 fs-1"></i>
                        }
                        className="form-control d-flex w-250px"
                        placeholder="Search by Search Term"
                        size="large"
                        value={all_filters?.search_term}
                        onChange={(e) => {
                          set_all_filters({
                            ...all_filters,
                            search_term: e.target.value,
                          });
                        }}
                        onPressEnter={(e) => applyFilters({ search_term: (e.target as HTMLInputElement).value })}
                      />
                    </div>
                    <AttributionToggle />
                    <div className="position-relative me-1">
                      <RangePickerESF
                        className="ant_common_input w-100 w-250px form-control d-flex"
                        id="ivcsr_date_picker"
                        size="large"
                        allowClear={false}
                        format={DateFormat}
                        value={[all_filters?.start_date, all_filters?.end_date]}
                        getPopupContainer={(triggerNode) =>
                          triggerNode.parentNode
                        }
                        onChange={(e) => applyFilters({ start_date: e?.[0], end_date: e?.[1] })}
                      />
                    </div>
                    <div className="position-relative">
                      <Input
                        placeholder="Search by Campaign Name"
                        size="large"
                        value={all_filters?.campaign_name}
                        onChange={(e) => {
                          set_all_filters({
                            ...all_filters,
                            campaign_name: e.target.value,
                          });
                        }}
                        onPressEnter={(e) => applyFilters({ campaign_name: (e.target as HTMLInputElement).value })}
                      />
                    </div>
                    <div className="position-relative me-1">
                      <Select
                        className="w-180px"
                        size="large"
                        placeholder="Campaign Type"
                        options={[
                          {
                            label: "Sponsored Product",
                            value: "SPONSORED_PRODUCTS",
                          },
                          // {
                          //   label: "Sponsored Display",
                          //   value: "SPONSORED_DISPLAY",
                          // },
                          {
                            label: "Sponsored Brand",
                            value: "SPONSORED_BRANDS",
                          },
                          { label: "Sponsored TV", value: "SPONSORED_TV" },
                        ]}
                        allowClear
                        value={all_filters?.campaign_type}
                        onChange={(e) => applyFilters({ campaign_type: e })}
                      />
                    </div>
                    <div className="position-relative me-1">
                      <Select
                        className="w-150px"
                        size="large"
                        placeholder="Campaign Status"
                        options={[
                          { label: "PAUSED", value: "PAUSED" },
                          { label: "ENABLED", value: "ENABLED" },
                        ]}
                        allowClear
                        value={all_filters?.campaign_status}
                        onChange={(e) => applyFilters({ campaign_status: e })}
                      />
                    </div>
                    <div className="position-relative me-1">
                      <Select
                        className="w-150px"
                        size="large"
                        placeholder="Campaign Status"
                        options={[
                          { label: "Auto", value: "AUTO" },
                          { label: "Manual", value: "MANUAL" },
                        ]}
                        allowClear
                        value={all_filters?.targeting_type}
                        onChange={(e) => applyFilters({ targeting_type: e })}
                      />
                    </div>
                    <div className="position-relative me-1">
                      <Select
                        className="w-150px"
                        size="large"
                        placeholder="Keyword Status"
                        options={[
                          {
                            label: "Enabled",
                            value: "ENABLED",
                          },
                          {
                            label: "Paused",
                            value: "PAUSED",
                          },
                          {
                            label: "Archived",
                            value: "ARCHIVED",
                          },
                        ]}
                        allowClear
                        value={all_filters?.ad_keyword_status}
                        onChange={(e) => applyFilters({ ad_keyword_status: e })}
                      />
                    </div>
                    <div className="position-relative me-1">
                      <Select
                        className="w-150px"
                        size="large"
                        placeholder="Keyword Type"
                        options={[
                          {
                            label: "Exact",
                            value: "EXACT",
                          },
                          {
                            label: "Broad",
                            value: "BROAD",
                          },
                          {
                            label: "Phrase",
                            value: "PHRASE",
                          },
                        ]}
                        allowClear
                        value={all_filters?.match_type}
                        onChange={(e) => applyFilters({ match_type: e })}
                      />
                    </div>
                    <div className="position-relative me-2">
                      <Select
                        className="w-200px"
                        size="large"
                        placeholder="Select Marketplace"
                        options={GetMarketplaceList(marketplace_list)}
                        value={selected_marketplace}
                        onChange={(e) => changeMarketplace(e)}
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
                                  clearMetrics();
                                  setIsOpenMetricsPopover(false);
                                }}
                              >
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
                                {
                                  attribute: null,
                                  operator: null,
                                  value: "",
                                },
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
                    <div className="position-relative">
                      <Dropdown
                        menu={{
                          items,
                        }}
                        placement="bottom"
                        disabled={selectedKeyword?.length > 0 ? false : true}
                        trigger={["click"]}
                      >
                        <button className="btn btn-light btn-sm ">
                          Update Keyword
                        </button>
                      </Dropdown>
                    </div>
                    {isAdmin && (
                      <div className="position-relative">
                        <button
                          className="btn btn-light-primary h-40px"
                          disabled={syncLoading}
                          onClick={SyncTargeting}
                        >
                          {syncLoading ? (
                            <span className="spinner-border spinner-border-sm me-1" />
                          ) : (
                            <i className="ki-outline ki-arrows-circle fs-4 me-1" />
                          )}
                          Sync
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
              {/*end::Header*/}
              <div className="separator separator-dashed my-2"></div>
              {/*begin::Body*/}
              <div className="card-body py-2">
                {/*begin::Table container*/}
                <div className="table-responsive">
                  {initialLoading ? (
                    <TableSkeleton columns={columns} rowCount={10} />
                  ) : (
                  <EsfTable
                    columns={columns?.map((d) => ({
                      ...d,
                      // width: d?.title?.length * 13,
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
                    setSortFilters={setSortFilters}
                    sortFilters={sortFilters}
                    setSortOrderColumns={setSortOrderColumns}
                    onSortChange={(sort, _page, _size, order_column) => onSortChange(sort, order_column)}
                    summary={() => (
                      <Table.Summary fixed>
                        <Table.Summary.Row>
                          <Table.Summary.Cell index={0} colSpan={3}>
                            <label className="fw-bold fs-5">
                              Total {totalPage} Search Term
                            </label>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell
                            index={1}
                            colSpan={7}
                          ></Table.Summary.Cell>
                          {/* Totals come from the backend as sums over the whole filtered
                              range, with every ratio recomputed from those sums. */}
                          <Table.Summary.Cell index={10}>
                            <label className="fw-bold">
                              {NumberWithCommas(sum_of_all_data?.clicks ?? 0)}
                            </label>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={11}>
                            <label className="fw-bold">
                              {selected_currency_sign}
                              {NumberWithCommas(sum_of_all_data?.cost ?? 0)}
                            </label>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={12}>
                            <label className="fw-bold">
                              {selected_currency_sign}
                              {NumberWithCommas(sum_of_all_data?.CPC ?? 0)}
                            </label>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={13}>
                            <label className="fw-bold">
                              {NumberWithCommas(sum_of_all_data?.CPM ?? 0)}
                            </label>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={14}>
                            <label className="fw-bold">
                              {NumberWithCommas(sum_of_all_data?.CTR ?? 0)}%
                            </label>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={15}>
                            <label className="fw-bold">
                              {NumberWithCommas(sum_of_all_data?.ACoS ?? 0)}%
                            </label>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={16}>
                            <label className="fw-bold">
                              {NumberWithCommas(sum_of_all_data?.RoAS ?? 0)}
                            </label>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={17}>
                            <label className="fw-bold">
                              {NumberWithCommas(sum_of_all_data?.RoAS_per ?? 0)}%
                            </label>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={18}>
                            <label className="fw-bold">
                              {NumberWithCommas(sum_of_all_data?.SPC ?? 0)}
                            </label>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={19}>
                            <label className="fw-bold">
                              {NumberWithCommas(sum_of_all_data?.SPM ?? 0)}
                            </label>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={20}>
                            <label className="fw-bold">
                              {selected_currency_sign}
                              {NumberWithCommas(sum_of_all_data?.sales ?? 0)}
                            </label>
                          </Table.Summary.Cell>
                        </Table.Summary.Row>
                      </Table.Summary>
                    )}
                  />
                  )}
                </div>
                <Pagination
                  loading={loading}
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
      {isOpenBulkOperationModal && (
        <ReportBulkAction
          show={isOpenBulkOperationModal}
          operationType={bulkOperationType}
          selectedKeyword={selectedKeyword}
          selected_marketplace={selected_marketplace}
          setLoading={setLoading}
          onHide={() => {
            setbulkOperationType("");
            setSelectedKeyword([]);
            setIsOpenBulkOperationModal(false);
          }}
          onSuccess={() => {
            refreshList();
            setbulkOperationType("");
            setSelectedKeyword([]);
            setIsOpenBulkOperationModal(false);
          }}
        />
      )}
    </>
  );
};

export default KeywordSearchTermsReport;
