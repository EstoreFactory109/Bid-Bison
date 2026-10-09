import React, { useContext, useEffect, useRef, useState } from "react";
import dayjs from "dayjs";
import {
  ConvertParams,
  DateFormat,
  DefaultPerPage,
  DisplayNotification,
  GetMarketplaceDropdown,
  getPreferredMarketplaceId,
  GetMarketplaceList,
  NumberWithCommas,
  safeJsonParse,
} from "../../../../config";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { Input, message, Popover, Select, Table, Tag } from "antd";
import RangePickerESF from "../../../../component/range-picker";
import EsfTable from "../../../../component/esf-table";
import Pagination from "../../../../component/esf-table/lib/pagination";
import { GlobalContext } from "../../../../commonContext";
import CreatePortfolio from "./lib/create-portfolio";
import { metrics_filter } from "../../../../config";
import { canLoadPageData } from "../../../../core/auth/subscriptionAccess";
import AttributionToggle from "../../../../component/attribution-toggle";
import { useAttributionWindow } from "../../../../core/attribution/attributionWindow";
const PortfolioList = (props) => {
  const {
    selectedPortfolioData,
    setSelectedPortfolioData,
    isVisible,
    setIsVisible,
  } = props;
  const contextValue = useContext(GlobalContext);

  const getProfileId = () => {
    const acc = safeJsonParse(contextValue?.data?.selected_account);
    return acc?.credential_type === "Advertising-API" ? (acc?.profile_id ?? undefined) : undefined;
  };
  const [loading, setLoading] = useState(true);
  const [list, set_list] = useState([]);
  const [totalPage, setTotalPage] = useState(1);
  const [selected_marketplace, set_selected_marketplace] = useState(null);
  const [marketplace_list, set_marketplace_list] = useState([]);
  const [currency_list, set_currency_list] = useState({});
  const [selected_currency_sign, set_selected_currency_sign] = useState("");
  const [campaignView, setCampaignView] = useState(false);
  const [isOpenModal, setIsOpenModal] = useState(false);
  const [allowApi, setAllowApi] = useState(false);

  // Metrics Filter Start
  const [isOpenMetricsPopover, setIsOpenMetricsPopover] = useState(false);
  const [metrics_filter_obj, set_metrics_filter_obj] = useState([]);
  const [sum_of_all_data, set_sum_of_all_data] = useState({});
  const [budgetAmount, setBudgetAmount] = useState("");
  // const [metrics_filter, set_metrics_filter] = useState({
  //   attributes_dd_data: {
  //     ACoS: "ACOS",
  //     RoAS: "ROAS",
  //     spends: "Spends",
  //     sales: "Total Sales",
  //     cpc: "CPC",
  //     cvr: "Conversion Rate",
  //     unit_ordered: "Orders",
  //     clicks: "Clicks",
  //     impressions: "Impressions",
  //     ctr: "CTR",
  //     ad_sales_percentage: "Ad Sales Percentage",
  //     total_sales: "Total Sales",
  //     total_orders: "Total Orders",
  //     total_acos: "Total ACOS",
  //     SPC: "Selection price and convenience (SPC)",
  //     SPM: "Sales Performance Management (SPM)",
  //   },
  //   operators_dd_data: {
  //     ">=": ">=",
  //     "<=": "<=",
  //     ">": ">",
  //     "<": "<",
  //     "==": "=",
  //   },
  // });

  // Metrics Filter Start
  const [sortFilters, setSortFilters] = useState("");
  const [sortOrderColumns, setSortOrderColumns] = useState("");

  const [all_filters, set_all_filters] = useState({
    page: 1,
    "per-page": DefaultPerPage,
    marketplace_id: null,
    ad_keyword_status: null,
    keyword_type: null,
    search: null,
    campaign_status: null,
    campaign_type: null,
    start_date: dayjs().subtract(30, "d"),
    end_date: dayjs().subtract(1, "d"),
  });

  useEffect(() => {
    localStorage.setItem("token_type", "");
    // Determine if API calls are allowed based on user_data.stripe_status
    const userDataRaw = localStorage.getItem("user_data");
    const userData = userDataRaw ? JSON.parse(userDataRaw) : null;
    const stripeStatus = userData?.stripe_status;
    const isAllowed = canLoadPageData(stripeStatus);

    setAllowApi(isAllowed);
    if (!isAllowed) {
      setLoading(false);
      return; // Do not call any API on this page
    }
    if (isAllowed) {
      if (contextValue?.data?.user_type == 2) {
        if (localStorage.getItem("sub_user_list")) {
          GetMarketplace();
        } else {
          setLoading(false);
          DisplayNotification("error", "Error", "User not found");
        }
      } else {
        GetMarketplace();
      }
    }
  }, [contextValue?.data?.selected_sub_user, contextValue?.data?.selected_account]);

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
      GetPortfolioList({
        ...all_filters,
        start_date: dayjs(all_filters?.start_date?.$d).format("YYYY-MM-DD"),
        end_date: dayjs(all_filters?.end_date?.$d).format("YYYY-MM-DD"),
        marketplace_id: getPreferredMarketplaceId(marketplace?.marketplace_list),
        profile_id: getProfileId(),
        metric_filter: metrics_filter_obj?.length > 0 ? metrics_filter_obj : [],
        order_column: sortOrderColumns,
        order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
      });
    } else {
      setLoading(false);
    }
  };

  const GetPortfolioList = async (data) => {
    setLoading(true);
    const response = await MakeApiCall(
      `advertising/get-all-portfolios`,
      `post`,
      data,
      true
    );
    if (response?.status) {
      setLoading(false);
      set_list(response?.data?.records);
      setTotalPage(response?.data?.pagination?.totalCount);
      set_sum_of_all_data(response?.data?.sum_of_column_data);
    } else {
      setLoading(false);
      // DisplayNotification("error", "Error", response?.message);
    }
  };

  // Attribution window changed: refetch the current page with the current filters.
  const [attributionWindow] = useAttributionWindow();
  const attributionFirstRun = useRef(true);
  useEffect(() => {
    if (attributionFirstRun.current) {
      attributionFirstRun.current = false;
      return;
    }
    if (!allowApi || !selected_marketplace) return;
    GetPortfolioList({
      ...all_filters,
      marketplace_id: selected_marketplace,
      profile_id: getProfileId(),
      start_date: dayjs(all_filters?.start_date).format("YYYY-MM-DD"),
      end_date: dayjs(all_filters?.end_date).format("YYYY-MM-DD"),
      metric_filter: metrics_filter_obj?.length > 0 ? metrics_filter_obj : [],
      order_column: sortOrderColumns,
      order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
    });
  }, [attributionWindow]);

  const onPageNo = (e) => {
    set_all_filters({ ...all_filters, page: e });
    setLoading(true);
    const apiObj = {
      ...all_filters,
      page: e,
      "per-page": all_filters?.["per-page"],
      start_date: dayjs(all_filters?.start_date?.$d).format("YYYY-MM-DD"),
      end_date: dayjs(all_filters?.end_date?.$d).format("YYYY-MM-DD"),
      metric_filter: metrics_filter_obj?.length > 0 ? metrics_filter_obj : [],
      order_column: sortOrderColumns,
      order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
    };
    GetPortfolioList(apiObj);
  };

  const onPerPage = (e) => {
    set_all_filters({ ...all_filters, page: 1, "per-page": e });
    setLoading(true);
    const apiObj = {
      ...all_filters,
      page: 1,
      "per-page": e,
      start_date: dayjs(all_filters?.start_date?.$d).format("YYYY-MM-DD"),
      end_date: dayjs(all_filters?.end_date?.$d).format("YYYY-MM-DD"),
      metric_filter: metrics_filter_obj?.length > 0 ? metrics_filter_obj : [],
      order_column: sortOrderColumns,
      order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
    };
    GetPortfolioList(apiObj);
  };

  const UpdatePortfolioBudget = async (body) => {
    message.destroy();
    message.loading("Loading", 0);
    const response = await MakeApiCall(
      "advertising/update-portfolio",
      "put",
      body,
      true,
      false
    );
    if (response?.status) {
      message.destroy();
      set_all_filters({
        ...all_filters,
        page: 1,
        "per-page": DefaultPerPage,
      });
      const apiObj = {
        ...all_filters,
        page: 1,
        "per-page": DefaultPerPage,
        start_date: dayjs(all_filters?.start_date?.$d).format("YYYY-MM-DD"),
        end_date: dayjs(all_filters?.end_date?.$d).format("YYYY-MM-DD"),
        metric_filter: metrics_filter_obj?.length > 0 ? metrics_filter_obj : [],
        order_column: sortOrderColumns,
        order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
      };
      setLoading(true);
      GetPortfolioList(apiObj);
      DisplayNotification("success", "Success", response?.message);
    } else {
      message.destroy();
      const errorMsg = Object.entries(response?.data);
      DisplayNotification(
        "error",
        "Error",
        errorMsg?.[0]?.[1] || response?.message
      );
    }
  };

  const columns = [
    {
      title: "#",
      width: 20,
      fixed: "left",
      render: (text) => (
        <span>
          {(all_filters?.page - 1) * all_filters?.["per-page"] + 1 + text?.key}
        </span>
      ),
    },
    {
      title: "Portfolio", // Updated title
      width: 250,
      dataIndex: "name",
      key: "name",
      sortOn: true,
      render: (text, record) => (
        <>
          <div
            className="fw-bold min-w-200px text-gray-900"
            style={{ cursor: "pointer" }}
            onClick={() => {
              setSelectedPortfolioData(record);
              setIsVisible("campaign");
            }}
          >
            {text}
          </div>
        </>
      ),
    },

    {
      title: "Portfolio Budget", // Updated title
      width: 150,
      sortOn: true,
      dataIndex: "budget_amount",
      key: "budget_amount",
      render: (text, record) => {
        return (
          <div>
            {record?.budget_amount ? (
              <>
                <span>
                  {selected_currency_sign}
                  {record?.budget_amount}
                </span>
              </>
            ) : (
              "-"
            )}{" "}
            <Popover
              title="Update Budget"
              onOpenChange={() => {
                setBudgetAmount("");
              }}
              content={
                <div className="text-center">
                  <Input
                    value={budgetAmount}
                    onChange={(e) => {
                      setBudgetAmount(e.target.value);
                    }}
                  />
                  <button
                    className="btn btn-primary btn-sm mt-4"
                    onClick={() => {
                      const data = {
                        marketplace_id: selected_marketplace,
                        portfolio_id: record?.portfolioId,
                        amount: budgetAmount,
                        name: record?.name,
                        //"start_date": "2024-10-01",
                        //"end_date": "2024-10-03",
                      };
                      message.destroy();
                      message.loading("Loading...", 0);
                      UpdatePortfolioBudget(data);
                    }}
                    disabled={!budgetAmount}
                  >
                    Save
                  </button>
                </div>
              }
              trigger="click"
            >
              <i className="ki-outline ki-pencil fs-2 text-success" />
            </Popover>
          </div>
        );
      },
    },

    {
      title: "Portfolio Start Date", // Updated title
      width: 150,
      render: (text) => (
        <span className="">
          {text?.budget_start_date
            ? dayjs(text?.budget_start_date)?.format("MMM DD, YYYY")
            : "-"}
        </span>
      ),
    },

    // {

    //   title: "Advertising Account", // Updated title

    //   dataIndex: "advertising_account",

    //   key: "advertising_account",

    //   width: 150,

    // },

    {
      title: "Portfolio End Date", // Updated title
      width: 150,
      render: (text) => (
        <span className="">
          {text?.budget_end_date
            ? dayjs(text?.budget_end_date)?.format("MMM DD, YYYY")
            : "-"}
        </span>
      ),
    },

    // {

    //   title: "Campaign", // Updated title

    //   dataIndex: "campaign_name",

    //   key: "campaign_name",

    //   width: 150,

    // },

    {
      title: "Clicks",
      dataIndex: "clicks",
      key: "clicks",
      width: 130,
      sortOn: true,
      render: (text) => <span className="">{NumberWithCommas(text)}</span>,
    },

    {
      title: "Cost",
      dataIndex: "spend",
      key: "spend",
      width: 130,
      sortOn: true,
      render: (text) => (
        <span className="">
          {selected_currency_sign}
          {NumberWithCommas(text)}
        </span>
      ),
    },

    {
      title: "ACoS",
      dataIndex: "ACoS",
      key: "ACoS",
      sortOn: true,
      width: 130,
      render: (text) => <span className="">{NumberWithCommas(text)}%</span>,
    },

    {
      title: "Cost-per-click (CPC)",
      dataIndex: "CPC",
      key: "CPC",
      sortOn: true,
      width: 200,
      render: (text) => {
        return (
          <span>
            {selected_currency_sign}
            {text || "0"}
          </span>
        );
      },
    },

    {
      title: "Cost-per-mile(CPM)",
      dataIndex: "CPM",
      key: "CPM",
      sortOn: true,
      width: 200,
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
      title: "Click-through rate for views (CTR)",
      dataIndex: "CTR",
      key: "CTR",
      sortOn: true,
      width: 200,
      render: (text) => {
        return <div>{NumberWithCommas(text)}</div>;
      },
    },

    {
      title: "Return on ad spend (ROAS)",
      dataIndex: "RoAS",
      key: "RoAS",
      sortOn: true,
      width: 200,
      render: (text, record) => {
        return (
          <span>
            {/* {selected_currency_sign} */}
            {text}
          </span>
        );
      },
    },

    {
      title: "RoAS Per",
      dataIndex: "RoAS_per",
      key: "RoAS_per",
      sortOn: true,
      width: 150,
      render: (text, record) => {
        return <span>{NumberWithCommas(text)}%</span>;
      },
    },

    {
      title: "SPC",
      dataIndex: "SPC",
      key: "SPC",
      sortOn: true,
      width: 140,
      render: (text, record) => {
        return <span>{NumberWithCommas(text)}%</span>;
      },
    },

    {
      title: "SPM",
      dataIndex: "SPM",
      key: "SPM",
      sortOn: true,
      width: 140,
      render: (text, record) => {
        return <span>{NumberWithCommas(text)}%</span>;
      },
    },

    {
      title: "Impressions",
      dataIndex: "impressions",
      key: "impressions",
      sortOn: true,
      width: 160,
      render: (text) => <span className="">{NumberWithCommas(text)}</span>,
    },

    {
      title: "Attributed Sales",
      dataIndex: "sales14d",
      key: "sales14d",
      sortOn: true,
      width: 180,
      render: (text) => (
        <div className="w-100px">
          {selected_currency_sign}
          {NumberWithCommas(text)}
        </div>
      ),
    },

    {
      title: "Action",
      width: 100,
      fixed: "right",
      render: (text) => (
        <span
          className="btn btn-icon bg-light btn-active-color-success btn-sm me-2"
          onClick={() => {
            setSelectedPortfolioData(text);
            setIsOpenModal(true);
          }}
        >
          <i className="ki-outline ki-pencil fs-2 text-success" />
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
                    <Input
                      prefix={
                        <i class="ki-outline ki-magnifier text-gray-800 fs-1"></i>
                      }
                      placeholder="Search by Portfolio Name"
                      className="form-control d-flex"
                      size="large"
                      value={all_filters?.search}
                      onChange={(e) => {
                        set_all_filters({
                          ...all_filters,
                          search: e.target.value,
                        });
                      }}
                      onPressEnter={(e) => {
                        set_all_filters({
                          ...all_filters,
                          page: 1,
                          "per-page": DefaultPerPage,
                        });
                        const apiObj = {
                          ...all_filters,
                          page: 1,
                          "per-page": DefaultPerPage,
                          search: e.target.value,
                          start_date: dayjs(all_filters?.start_date?.$d).format(
                            "YYYY-MM-DD"
                          ),
                          end_date: dayjs(all_filters?.end_date?.$d).format(
                            "YYYY-MM-DD"
                          ),
                          metric_filter:
                            metrics_filter_obj?.length > 0
                              ? metrics_filter_obj
                              : [],
                          order_column: sortOrderColumns,
                          order_value: sortFilters?.startsWith("-")
                            ? "SORT_ASC"
                            : "SORT_DESC",
                        };
                        setLoading(true);
                        GetPortfolioList(apiObj);
                      }}
                    />
                  </div>
                </div>
                <div className="card-toolbar">
                  <div class="d-flex flex-stack flex-wrap gap-4">
                    <AttributionToggle />
                    <div className="position-relative me-1">
                      <RangePickerESF
                        className="ant_common_input w-100 form-control d-flex w-250px"
                        id="ivcsr_date_picker"
                        size="large"
                        allowClear={false}
                        format={DateFormat}
                        value={[all_filters?.start_date, all_filters?.end_date]}
                        getPopupContainer={(triggerNode) =>
                          triggerNode.parentNode
                        }
                        onChange={(e) => {
                          const filters_ = all_filters;
                          filters_.start_date = e?.[0];
                          filters_.end_date = e?.[1];
                          set_all_filters({
                            ...filters_,
                            page: 1,
                            "per-page": DefaultPerPage,
                          });
                          const apiObj = {
                            ...filters_,
                            page: 1,
                            "per-page": DefaultPerPage,
                            start_date: dayjs(e?.[0]?.$d).format("YYYY-MM-DD"),
                            end_date: dayjs(e?.[1]?.$d).format("YYYY-MM-DD"),
                            metric_filter:
                              metrics_filter_obj?.length > 0
                                ? metrics_filter_obj
                                : [],
                            order_column: sortOrderColumns,
                            order_value: sortFilters?.startsWith("-")
                              ? "SORT_ASC"
                              : "SORT_DESC",
                          };
                          GetPortfolioList(apiObj);
                        }}
                      />
                    </div>
                    {/* <div className="position-relative me-1">
                      <Select
                        className="w-200px"
                        size="large"
                        placeholder="Campaign Type"
                        options={[
                          {
                            label: "Sponsored Product",
                            value: "SPONSORED_PRODUCTS",
                          },
                          {
                            label: "Sponsored Display",
                            value: "SPONSORED_DISPLAY",
                          },
                          {
                            label: "Sponsored Brand",
                            value: "SPONSORED_BRANDS",
                          },
                          { label: "Sponsored TV", value: "SPONSORED_TV" },
                        ]}
                        allowClear
                        value={all_filters?.campaign_type}
                        onChange={(e) => {
                          const apiObj = {
                            ...all_filters,
                            page: 1,
                            "per-page": DefaultPerPage,
                            campaign_type: e,
                          };
                          set_all_filters(apiObj);
                          setLoading(true);
                          GetPortfolioList({
                            ...apiObj,
                            start_date: dayjs(
                              all_filters?.start_date?.$d
                            ).format("YYYY-MM-DD"),
                            end_date: dayjs(all_filters?.end_date?.$d).format(
                              "YYYY-MM-DD"
                            ),
                            metric_filter:
                               metrics_filter_obj?.length > 0
                              ? metrics_filter_obj
                              : [],
                            order_column: sortOrderColumns,
                            order_value: sortFilters?.startsWith("-")
                              ? "SORT_ASC"
                              : "SORT_DESC",
                          });
                        }}
                      />
                    </div>
                    <div className="position-relative me-1">
                      <Select
                        className="w-200px"
                        size="large"
                        placeholder="Campaign Status"
                        options={[
                          { label: "PAUSED", value: "PAUSED" },
                          { label: "ENABLED", value: "ENABLED" },
                        ]}
                        allowClear
                        value={all_filters?.campaign_status}
                        onChange={(e) => {
                          const apiObj = {
                            ...all_filters,
                            page: 1,
                            "per-page": DefaultPerPage,
                            campaign_status: e,
                          };
                          set_all_filters(apiObj);
                          setLoading(true);
                          GetPortfolioList({
                            ...apiObj,
                            start_date: dayjs(
                              all_filters?.start_date?.$d
                            ).format("YYYY-MM-DD"),
                            end_date: dayjs(all_filters?.end_date?.$d).format(
                              "YYYY-MM-DD"
                            ),
                            metric_filter:
                               metrics_filter_obj?.length > 0
                              ? metrics_filter_obj
                              : [],
                            order_column: sortOrderColumns,
                            order_value: sortFilters?.startsWith("-")
                              ? "SORT_ASC"
                              : "SORT_DESC",
                          });
                        }}
                      />
                    </div>
                    <div className="position-relative me-1">
                      <Select
                        className="w-200px"
                        size="large"
                        placeholder="Keyword Status"
                        options={[
                          {
                            label: "Enabled",
                            value: "enabled",
                          },
                          {
                            label: "Paused",
                            value: "paused",
                          },
                          {
                            label: "Archived",
                            value: "archived",
                          },
                        ]}
                        allowClear
                        value={all_filters?.ad_keyword_status}
                        onChange={(e) => {
                          const apiObj = {
                            ...all_filters,
                            page: 1,
                            "per-page": DefaultPerPage,
                            ad_keyword_status: e,
                          };
                          set_all_filters(apiObj);
                          setLoading(true);
                          GetPortfolioList({
                            ...apiObj,
                            start_date: dayjs(
                              all_filters?.start_date?.$d
                            ).format("YYYY-MM-DD"),
                            end_date: dayjs(all_filters?.end_date?.$d).format(
                              "YYYY-MM-DD"
                            ),
                            metric_filter:
                               metrics_filter_obj?.length > 0
                              ? metrics_filter_obj
                              : [],
                            order_column: sortOrderColumns,
                            order_value: sortFilters?.startsWith("-")
                              ? "SORT_ASC"
                              : "SORT_DESC",
                          });
                        }}
                      />
                    </div>
                    <div className="position-relative me-1">
                      <Select
                        className="w-200px"
                        size="large"
                        placeholder="Keyword Type"
                        options={[
                          {
                            label: "Exact",
                            value: "exact",
                          },
                          {
                            label: "Broad",
                            value: "broad",
                          },
                          {
                            label: "Phrase",
                            value: "phrase",
                          },
                        ]}
                        allowClear
                        value={all_filters?.keyword_type}
                        onChange={(e) => {
                          const apiObj = {
                            ...all_filters,
                            page: 1,
                            "per-page": DefaultPerPage,
                            keyword_type: e,
                          };
                          set_all_filters(apiObj);
                          setLoading(true);
                          GetPortfolioList({
                            ...apiObj,
                            start_date: dayjs(
                              all_filters?.start_date?.$d
                            ).format("YYYY-MM-DD"),
                            end_date: dayjs(all_filters?.end_date?.$d).format(
                              "YYYY-MM-DD"
                            ),
                            metric_filter:
                               metrics_filter_obj?.length > 0
                              ? metrics_filter_obj
                              : [],
                            order_column: sortOrderColumns,
                            order_value: sortFilters?.startsWith("-")
                              ? "SORT_ASC"
                              : "SORT_DESC",
                          });
                        }}
                      />
                    </div> */}
                    <div className="position-relative">
                      <Select
                        className="w-200px"
                        size="large"
                        variant="filled"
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
                                  setLoading(true);
                                  GetPortfolioList({
                                    ...all_filters,
                                    order_value: sortFilters?.startsWith("-")
                                      ? "SORT_ASC"
                                      : "SORT_DESC",
                                    start_date: dayjs(
                                      all_filters?.start_date?.$d
                                    ).format("YYYY-MM-DD"),
                                    end_date: dayjs(
                                      all_filters?.end_date?.$d
                                    ).format("YYYY-MM-DD"),
                                    metric_filter: [],
                                  });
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
                                  const apiObj = {
                                    ...all_filters,
                                    metric_filter: metrics_filter_obj || [],
                                  };
                                  set_all_filters({
                                    ...all_filters,
                                  });
                                  setLoading(true);
                                  GetPortfolioList({
                                    ...apiObj,

                                    start_date: dayjs(
                                      all_filters?.start_date?.$d
                                    ).format("YYYY-MM-DD"),
                                    end_date: dayjs(
                                      all_filters?.end_date?.$d
                                    ).format("YYYY-MM-DD"),
                                    metric_filter:
                                      metrics_filter_obj?.length > 0
                                        ? metrics_filter_obj
                                        : [],
                                  });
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
                                  value: null,
                                },
                              ]);
                            }
                            setIsOpenMetricsPopover(true);
                          }}
                        >
                          <i className="ki-outline ki-plus fs-2" />
                          Metrics
                        </button>
                      </Popover>
                    </div>
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setIsOpenModal(true);
                      }}
                    >
                      <i className="ki-outline ki-plus fs-2" />
                      Create
                    </button>
                  </div>
                </div>
              </div>
              {/*end::Header*/}
              <div className="separator separator-dashed my-2"></div>
              {/*begin::Body*/}
              <div className="card-body py-2">
                <div className="d-flex align-items-center text-muted fs-7 mb-2">
                  <i className="ki-outline ki-information-5 fs-6 me-1" />
                  Totals include only campaigns assigned to a portfolio, so
                  they can be lower than the Dashboard.
                </div>
                {/*begin::Table container*/}
                <div className="table-responsive">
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
                    onSortChange={(
                      sort,
                      currentPage,
                      pageSize,
                      order_column
                    ) => {
                      set_all_filters({
                        ...all_filters,
                        page: 1,
                        "per-page": DefaultPerPage,
                      });
                      set_list([]);
                      setLoading(true);
                      GetPortfolioList({
                        ...all_filters,
                        page: 1,
                        "per-page": DefaultPerPage,
                        start_date: dayjs(all_filters?.start_date?.$d).format(
                          "YYYY-MM-DD"
                        ),
                        end_date: dayjs(all_filters?.end_date?.$d).format(
                          "YYYY-MM-DD"
                        ),
                        order_column: order_column,
                        order_value: sort?.startsWith("-")
                          ? "SORT_ASC"
                          : "SORT_DESC",
                      });
                    }}
                    summary={() => (
                      <Table.Summary fixed>
                        <Table.Summary.Row>
                          <Table.Summary.Cell index={0} colSpan={2}>
                            <label className="fw-bold fs-5">
                              Total {totalPage} Portfolio
                            </label>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell
                            index={1}
                            colSpan={3}
                          ></Table.Summary.Cell>
                          <Table.Summary.Cell index={2}>
                            {sum_of_all_data?.clicks}
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={3}>
                            {selected_currency_sign}{" "}
                            {sum_of_all_data?.spend || 0}
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={4}>
                            {sum_of_all_data?.ACoS}%
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={5}>
                            {selected_currency_sign}
                            {sum_of_all_data?.CPC}
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={6}>
                            {selected_currency_sign}
                            {sum_of_all_data?.CPM}
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={6}>
                            {sum_of_all_data?.CTR}
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={7}>
                            {/* {selected_currency_sign} */}
                            {sum_of_all_data?.RoAS}
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={8}>
                            {sum_of_all_data?.RoAS_per}
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={10}>
                            {sum_of_all_data?.SPC}%
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={11}>
                            {sum_of_all_data?.SPM}%
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={12}>
                            {sum_of_all_data?.impressions}
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={12}>
                            {selected_currency_sign} {sum_of_all_data?.sales}
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={13}></Table.Summary.Cell>
                        </Table.Summary.Row>
                      </Table.Summary>
                    )}
                  />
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
      {isOpenModal && (
        <CreatePortfolio
          show={isOpenModal}
          onHide={() => {
            setIsOpenModal(false);
            setSelectedPortfolioData({});
          }}
          data={selectedPortfolioData}
          marketplace_id={selected_marketplace}
        />
      )}
    </>
  );
};
export default PortfolioList;
