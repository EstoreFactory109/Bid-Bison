import {
  Input,
  Select,
  Popover,
  Tag,
  Table,
  message,
  Dropdown,
  Checkbox,
} from "antd";
import React, { useContext, useEffect, useRef, useState } from "react";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { GlobalContext } from "../../../../commonContext";
import EsfTable from "../../../../component/esf-table";
import Pagination from "../../../../component/esf-table/lib/pagination";
import NoDataTable from "../../../../component/no-data-table";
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
import CampaignModal from "./lib/campaign-modal";
import dayjs from "dayjs";
import RangePickerESF from "../../../../component/range-picker";
import AttributionToggle from "../../../../component/attribution-toggle";
import { useAttributionWindow } from "../../../../core/attribution/attributionWindow";
import { metrics_filter } from "../../../../config";
import ReportBulkAction from "./lib/report-bulk-action";
import MaxBidBar from "../../../../component/max-bid/max-bid-bar";
import AmazonSetBid, { isAmazonSetBid } from "../../../../component/amazon-set-bid/amazon-set-bid";
import TableSkeleton from "../../../../component/table-skeleton";
import { clearCacheByPrefix, getCached, setCached } from "../../../../utils/api-cache";
import { canLoadPageData } from "../../../../core/auth/subscriptionAccess";
import { formatTargetingText } from "../../../../utils/targeting-text";
import AiBadge, { useAiBadges } from "../../../../component/ai-activity/ai-badge";

const Keyword = () => {
  const contextValue = useContext(GlobalContext);
  const isAdmin = (contextValue as any)?.data?.isAdmin == 1;
  const getProfileId = () => {
    const acc = safeJsonParse(contextValue?.data?.selected_account);
    return acc?.credential_type === "Advertising-API" ? acc?.profile_id : undefined;
  };
  const [loading, setLoading] = useState(true);
  const [initialLoading, setInitialLoading] = useState(true);
  const [list, set_list] = useState([]);
  const [totalPage, setTotalPage] = useState(1);
  const [selected_marketplace, set_selected_marketplace] = useState(null);
  const aiBadges = useAiBadges(
    selected_marketplace,
    (list as any[]).map((r) => String(r?.keyword_id ?? "")).filter(Boolean),
  );
  const [marketplace_list, set_marketplace_list] = useState([]);
  const [currency_list, set_currency_list] = useState({});
  const [selected_currency_sign, set_selected_currency_sign] = useState("");
  const [selectedCamp, setSelectedCamp] = useState([]);
  const [campaignView, setCampaignView] = useState(false);
  // Metrics Filter Start
  const [isOpenMetricsPopover, setIsOpenMetricsPopover] = useState(false);
  const [metrics_filter_obj, set_metrics_filter_obj] = useState([]);
  const [sum_of_all_data, set_sum_of_all_data] = useState({});
  const [budgetAmount, setBudgetAmount] = useState("");
  const [keywordStatus, setKeywordStatus] = useState(null);
  // Which row's pencil editor is open ("bid:<id>" / "state:<id>"), so a save can close it.
  const [openEditor, setOpenEditor] = useState<string | null>(null);
  const [syncBidsLoading, setSyncBidsLoading] = useState(false);

  const [selectedKeyword, setSelectedKeyword] = useState([]);
  const [isOpenBulkOperationModal, setIsOpenBulkOperationModal] = useState();
  const [bulkOperationType, setbulkOperationType] = useState();

  const [sortFilters, setSortFilters] = useState("");
  const [sortOrderColumns, setSortOrderColumns] = useState("");
  const [allowApi, setAllowApi] = useState(false);

  const [all_filters, set_all_filters] = useState({
    page: 1,
    "per-page": DefaultPerPage,
    marketplace_id: null,
    ad_keyword_status: null,
    keyword_type: null,
    keyword: null,
    campaign_status: null,
    campaign_type: null,
    start_date: dayjs().subtract(30, "d"),
    end_date: dayjs().subtract(1, "d"),
  });

  // console.log("metrics_filter_obj", metrics_filter_obj)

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

  // Attribution window changed (AttributionToggle): refetch on the current filters,
  // page, sort and metric filters. The request interceptor adds the window itself.
  const [attributionWindow] = useAttributionWindow();
  const attributionFirstRun = useRef(true);
  useEffect(() => {
    if (attributionFirstRun.current) {
      attributionFirstRun.current = false;
      return;
    }
    if (!allowApi || !selected_marketplace) return;
    setLoading(true);
    GetKeywordList({
      ...all_filters,
      marketplace_id: selected_marketplace,
      profile_id: getProfileId(),
      start_date: dayjs(all_filters?.start_date).format("YYYY-MM-DD"),
      end_date: dayjs(all_filters?.end_date).format("YYYY-MM-DD"),
      metric_filter:
        metrics_filter_obj?.length > 0
          ? JSON.stringify(metrics_filter_obj)
          : [],
      order_column: sortOrderColumns,
      order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
    });
  }, [attributionWindow]);

  const GetMarketplace = async () => {
    const marketplace = await GetMarketplaceDropdown();
    if (marketplace?.marketplace_list?.length > 0) {
      const preferredId = getPreferredMarketplaceId(marketplace?.marketplace_list);
      set_marketplace_list(marketplace?.marketplace_list);
      set_selected_marketplace(preferredId);
      set_currency_list(marketplace?.currency_list);
      set_selected_currency_sign(
        marketplace?.currency_list[preferredId]
      );
      set_all_filters({
        ...all_filters,
        marketplace_id: preferredId,
      });
      GetKeywordList({
        ...all_filters,
        marketplace_id: preferredId,
        profile_id: getProfileId(),
        start_date: dayjs(all_filters?.start_date?.$d).format("YYYY-MM-DD"),
        end_date: dayjs(all_filters?.end_date?.$d).format("YYYY-MM-DD"),
        metric_filter:
          metrics_filter_obj?.length > 0
            ? JSON.stringify(metrics_filter_obj)
            : [],
        order_column: sortOrderColumns,
        order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
      });
    } else {
      setLoading(false);
    }
  };

  const GetKeywordList = async (filters) => {
    setLoading(true);
    const cacheKey = `keyword-list:${JSON.stringify(filters)}`;
    const cached = getCached(cacheKey);
    if (cached) {
      set_list(cached.records);
      setTotalPage(cached.pagination?.totalCount);
      set_sum_of_all_data(cached.keyword_sum_data ?? {});
      setLoading(false);
      setInitialLoading(false);
      return;
    }
    const response = await MakeApiCall(
      `targeting/keyword-list${ConvertParams(filters)}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      setCached(cacheKey, response?.data);
      setLoading(false);
      setInitialLoading(false);
      set_list(response?.data?.records);
      setTotalPage(response?.data?.pagination?.totalCount);
      set_sum_of_all_data(response?.data?.keyword_sum_data);
    } else {
      setLoading(false);
      setInitialLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };
  const onPageNo = (e) => {
    window.scrollTo({ top: 0, behavior: "smooth" });
    set_all_filters({ ...all_filters, page: e });
    setLoading(true);
    const apiObj = {
      ...all_filters,
      page: e,
      "per-page": all_filters?.["per-page"],
      start_date: dayjs(all_filters?.start_date?.$d).format("YYYY-MM-DD"),
      end_date: dayjs(all_filters?.end_date?.$d).format("YYYY-MM-DD"),
      metric_filter:
        metrics_filter_obj?.length > 0
          ? JSON.stringify(metrics_filter_obj)
          : [],
      order_column: sortOrderColumns,
      order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
    };
    GetKeywordList(apiObj);
  };

  const onPerPage = (e) => {
    window.scrollTo({ top: 0, behavior: "smooth" });
    set_all_filters({ ...all_filters, page: 1, "per-page": e });
    setLoading(true);
    const apiObj = {
      ...all_filters,
      page: 1,
      "per-page": e,
      start_date: dayjs(all_filters?.start_date?.$d).format("YYYY-MM-DD"),
      end_date: dayjs(all_filters?.end_date?.$d).format("YYYY-MM-DD"),
      metric_filter:
        metrics_filter_obj?.length > 0
          ? JSON.stringify(metrics_filter_obj)
          : [],
      order_column: sortOrderColumns,
      order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
    };
    GetKeywordList(apiObj);
  };
  // Reloads the page the seller is on, from the server: after a change the cached copy is
  // stale, and jumping back to page 1 with 10 rows lost their place in the list.
  const refreshList = () => {
    clearCacheByPrefix("keyword-list:");
    const apiObj = {
      ...all_filters,
      start_date: dayjs(all_filters?.start_date?.$d).format("YYYY-MM-DD"),
      end_date: dayjs(all_filters?.end_date?.$d).format("YYYY-MM-DD"),
      metric_filter:
        metrics_filter_obj?.length > 0
          ? JSON.stringify(metrics_filter_obj)
          : [],
      order_column: sortOrderColumns,
      order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
    };
    setLoading(true);
    GetKeywordList(apiObj);
  };

  /**
   * After a save, shows what Amazon accepted in the rows themselves (the bid actually sent,
   * which may be the max bid) instead of reloading the table. Returns how many rows changed.
   */
  const patchRows = (response, field: "keyword_bid" | "ad_keyword_status") => {
    const actions = (response?.data as any)?.data?.actions ?? [];
    const key = field === "keyword_bid" ? "bid" : "state";
    const sent = new Map<string, any>();
    for (const a of actions) {
      const v = a?.new_value?.[key];
      if (a?.status !== "failed" && v !== undefined && v !== null) sent.set(String(a.entity_id), v);
    }
    clearCacheByPrefix("keyword-list:");
    if (!sent.size) return 0;
    set_list((rows) => (rows || []).map((r) =>
      sent.has(String(r?.keyword_id)) ? { ...r, [field]: sent.get(String(r?.keyword_id)) } : r));
    return sent.size;
  };

  const SyncKeywordBids = async () => {
    if (!selected_marketplace) {
      DisplayNotification("error", "Error", "Please select a marketplace first.");
      return;
    }
    setSyncBidsLoading(true);
    const response = await MakeApiCall(
      "advertising/keyword-targeting/sync-bids",
      "post",
      { marketplace_id: selected_marketplace },
      true,
      false
    );
    setSyncBidsLoading(false);
    if (response?.status) {
      DisplayNotification(
        "success",
        "Sync Started",
        "Keyword bids are being synced from Amazon. Refresh the page in a minute to see updated bids."
      );
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const UpdateKeyword = async (body) => {
    message.destroy();
    message.loading("Loading", 0);
    const response = await MakeApiCall(
      "advertising/keyword-targeting/update-bid",
      "put",
      body,
      true,
      false
    );
    message.destroy();
    if (response?.status) {
      setOpenEditor(null);
      if (!patchRows(response, "keyword_bid")) refreshList();
    }
    if (response?.status && Number((response?.data as any)?.data?.failed_count ?? 0) > 0) {
      // Some rows were refused by Amazon: the message says how many and why.
      DisplayNotification("warning", "Not everything was updated", response?.message);
    } else if (response?.status && Number((response?.data as any)?.data?.capped_count ?? 0) > 0) {
      // Above the account's max bid: Amazon got the max instead.
      DisplayNotification("info", "Held at your max bid", response?.message);
    } else if (response?.status) {
      DisplayNotification(
        "success",
        "Updated Successfully",
        "Amazon accepted the new bid."
      );
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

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
    if (response?.status) {
      setOpenEditor(null);
      if (!patchRows(response, "ad_keyword_status")) refreshList();
    }
    if (response?.status && Number((response?.data as any)?.data?.failed_count ?? 0) > 0) {
      // Some rows were refused by Amazon: the message says how many and why.
      DisplayNotification("warning", "Not everything was updated", response?.message);
    } else if (response?.status) {
      DisplayNotification(
        "success",
        "Updated Successfully",
        "Amazon accepted the new status."
      );
    } else {
      DisplayNotification("error", "Error", response?.message);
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
      title: "Keyword",
      dataIndex: "keyword",
      key: "keyword",
      width: 250,
      sortOn: true,
      // Product/auto targets arrive as raw expressions (asin-expanded="B0…", close-match).
      render: (text, record) => {
        const label = formatTargetingText(text || record?.targeting);
        return label ? (
          <div className="d-flex flex-column align-items-start">
            <span className="fw-bold" title={text || record?.targeting}>{label}</span>
            <AiBadge info={aiBadges[String(record?.keyword_id ?? "")]} />
          </div>
        ) : (
          <span className="text-muted">-</span>
        );
      },
    },
    {
      title: "Keyword Match Type",
      dataIndex: "match_type",
      key: "match_type",
      width: 200,
      sortOn: true,
    },
    {
      title: "Keyword State",
      dataIndex: "ad_keyword_status",
      key: "ad_keyword_status",
      width: 150,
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
              open={openEditor === `state:${record?.keyword_id}`}
              onOpenChange={(o) => {
                setKeywordStatus(null);
                setOpenEditor(o ? `state:${record?.keyword_id}` : null);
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

    {
      title: "Keyword Bid",
      dataIndex: "keyword_bid",
      key: "keyword_bid",
      sortOn: true,
      width: 150,
      render: (text, record) => {
        // Amazon sets this SD bid (cost control rule): shown read-only, no edit.
        if (isAmazonSetBid(record)) {
          return <AmazonSetBid goalCpc={record?.goal_cpc} currency={selected_currency_sign} />;
        }
        return (
          <div>
            {record?.keyword_bid != null ? (
              <>
                <span>
                  {selected_currency_sign}
                  {record?.keyword_bid}
                </span>
              </>
            ) : (
              "-"
            )}
            <Popover
              title="Update Bid"
              open={openEditor === `bid:${record?.keyword_id}`}
              onOpenChange={(o) => {
                setBudgetAmount("");
                setOpenEditor(o ? `bid:${record?.keyword_id}` : null);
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
                        updates: [
                          {
                            keyword_id: record?.keyword_id,
                            bid: Number(budgetAmount),
                            campaign_type: record?.campaign_type,
                            targeting_type: record?.targeting_type,
                          },
                        ],
                      };
                      message.destroy();
                      message.loading("Loading...", 0);
                      UpdateKeyword(data);
                    }}
                    disabled={!budgetAmount}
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
    //   title: "Ad Group Name",
    //   dataIndex: "ad_group_name",
    //   key: "ad_group_name",
    //   width: 150,
    // },
    {
      title: "Campaigns",
      width: 300,
      sortOn: true,
      render: (text) => {
        // if (text?.rule_type === "budget") {
        //   return (
        //     <div style={{ display: "flex", alignItems: "center" }}>
        //       <div className="two-line">
        //         {Object.values(text?.campaign_list?.[0]) || "-"}
        //       </div>

        //       <span
        //         className="ms-2 "
        //         onClick={() => {
        //           setSelectedCamp(text?.campaign_list || []);
        //           setCampaignView(true);
        //         }}
        //       >
        //         <i className="ki-outline ki-eye fs-3 text-dark" />
        //       </span>
        //     </div>
        //   );
        // }

        return (
          <Popover
            content={
              <div
                style={{
                  height: "max-content",
                  maxWidth: "400px",
                }}
              >
                {text?.campaign_name}
              </div>
            }
            placement="bottom"
          >
            <span className="popoverActionIconSingleLine">
              {text?.campaign_name}
            </span>
          </Popover>
        );
      },
    },
    {
      title: "Campaign Type",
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
      width: 180,
      sortOn: true,
    },
    {
      title: "Clicks",
      dataIndex: "clicks",
      key: "clicks",
      width: 100,
      sortOn: true,
      render: (text) => <span className="">{NumberWithCommas(text)}</span>,
    },
    {
      title: "Cost",
      dataIndex: "cost",
      key: "cost",
      width: 120,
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
      width: 130,
      sortOn: true,
      render: (text) => <span className="">{NumberWithCommas(text)}%</span>,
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
            {NumberWithCommas(text) || "0"}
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
      width: 300,
      sortOn: true,
      render: (text) => {
        return <span>{NumberWithCommas(text)}</span>;
      },
    },
    {
      title: "Return on ad spend (ROAS)",
      dataIndex: "RoAS",
      key: "RoAS",
      width: 300,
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
        return <span>{NumberWithCommas(text)}%</span>;
      },
    },
    {
      title: "SPM",
      dataIndex: "SPM",
      key: "SPM",
      width: 200,
      sortOn: true,
      render: (text, record) => {
        return <span>{NumberWithCommas(text)}%</span>;
      },
    },
    {
      title: "Impressions",
      dataIndex: "impressions",
      key: "impressions",
      width: 150,
      sortOn: true,
      render: (text) => <span className="">{NumberWithCommas(text)}</span>,
    },
    {
      title: "Attributed Sales",
      dataIndex: "sales14d",
      key: "sales14d",
      width: 200,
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
    {
      key: "2",
      label: (
        <span
          onClick={() => {
            setIsOpenBulkOperationModal(true);
            setbulkOperationType("bid");
          }}
        >
          Update Bid
        </span>
      ),
    },
  ];
  return (
    <>
      <div className="container-fluid" id="kt_content_container">
        {/*begin::Row*/}
        <div className="row gy-5 g-xl-5 ">
          {/*begin::Col*/}
          <div className="col-xxl-12">
            {/*begin::Tables Widget 9*/}
            <div className="card card-xxl-stretch mb-5 mb-xl-8">
              {/*begin::Header*/}
              <div className="card-header border-0">
                <div className="card-toolbar">
                  <div className="d-flex  flex-wrap gap-4">
                    <div className="position-relative">
                      <Input
                        prefix={
                          <i class="ki-outline ki-magnifier text-gray-800 fs-1"></i>
                        }
                        placeholder="Search by Search Term"
                        size="large"
                        className="form-control d-flex w-150px"
                        value={all_filters?.keyword}
                        onChange={(e) => {
                          set_all_filters({
                            ...all_filters,
                            keyword: e.target.value,
                          });
                        }}
                        onPressEnter={(e) => {
                          const apiObj = {
                            ...all_filters,
                            page: 1,
                            "per-page": DefaultPerPage,
                            keyword: e.target.value,
                            start_date: dayjs(
                              all_filters?.start_date?.$d
                            ).format("YYYY-MM-DD"),
                            end_date: dayjs(all_filters?.end_date?.$d).format(
                              "YYYY-MM-DD"
                            ),
                            metric_filter:
                              metrics_filter_obj?.length > 0
                                ? JSON.stringify(metrics_filter_obj)
                                : [],
                            order_column: sortOrderColumns,
                            order_value: sortFilters?.startsWith("-")
                              ? "SORT_ASC"
                              : "SORT_DESC",
                          };
                          setLoading(true);
                          GetKeywordList(apiObj);
                        }}
                      />
                    </div>
                    <AttributionToggle />
                    <div className="position-relative me-1">
                      <RangePickerESF
                        className="ant_common_input w-100  w-250px form-control d-flex"
                        id="ivcsr_date_picker"
                        width={250}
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
                                ? JSON.stringify(metrics_filter_obj)
                                : [],
                            order_column: sortOrderColumns,
                            order_value: sortFilters?.startsWith("-")
                              ? "SORT_ASC"
                              : "SORT_DESC",
                          };
                          GetKeywordList(apiObj);
                        }}
                      />
                    </div>
                    <div className="position-relative me-1">
                      <Select
                        className="w-175px"
                        size="large"
                        placeholder="Campaign Type"
                        options={[
                          {
                            label: "Sponsored Product",
                            value: "SPONSORED_PRODUCTS",
                          },
                          // SD targets are in this report (stored as SPONSORED_DISPLAY), so they
                          // can be filtered on their own, e.g. to check an SD max bid.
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
                          GetKeywordList({
                            ...apiObj,
                            start_date: dayjs(
                              all_filters?.start_date?.$d
                            ).format("YYYY-MM-DD"),
                            end_date: dayjs(all_filters?.end_date?.$d).format(
                              "YYYY-MM-DD"
                            ),
                            metric_filter:
                              metrics_filter_obj?.length > 0
                                ? JSON.stringify(metrics_filter_obj)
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
                        className="w-150px"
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
                          GetKeywordList({
                            ...apiObj,
                            start_date: dayjs(
                              all_filters?.start_date?.$d
                            ).format("YYYY-MM-DD"),
                            end_date: dayjs(all_filters?.end_date?.$d).format(
                              "YYYY-MM-DD"
                            ),
                            metric_filter:
                              metrics_filter_obj?.length > 0
                                ? JSON.stringify(metrics_filter_obj)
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
                        className="w-150px"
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
                          GetKeywordList({
                            ...apiObj,
                            start_date: dayjs(
                              all_filters?.start_date?.$d
                            ).format("YYYY-MM-DD"),
                            end_date: dayjs(all_filters?.end_date?.$d).format(
                              "YYYY-MM-DD"
                            ),
                            metric_filter:
                              metrics_filter_obj?.length > 0
                                ? JSON.stringify(metrics_filter_obj)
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
                        className="w-150px"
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
                          GetKeywordList({
                            ...apiObj,
                            start_date: dayjs(
                              all_filters?.start_date?.$d
                            ).format("YYYY-MM-DD"),
                            end_date: dayjs(all_filters?.end_date?.$d).format(
                              "YYYY-MM-DD"
                            ),
                            metric_filter:
                              metrics_filter_obj?.length > 0
                                ? JSON.stringify(metrics_filter_obj)
                                : [],
                            order_column: sortOrderColumns,
                            order_value: sortFilters?.startsWith("-")
                              ? "SORT_ASC"
                              : "SORT_DESC",
                          });
                        }}
                      />
                    </div>
                    <div className="position-relative">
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
                              {/* <button
                                className="btn btn-light-danger btn-sm"
                                onClick={() => {
                                  set_metrics_filter_obj([
                                    {
                                      attribute: null,
                                      operator: null,
                                      value: "",
                                    },
                                  ]);
                                  setIsOpenMetricsPopover(false);
                                }}
                              >
                                Clear all
                              </button> */}

                              <button
                                className="btn btn-light-danger btn-sm"
                                onClick={() => {
                                  set_metrics_filter_obj([]);
                                  setLoading(true);
                                  GetKeywordList({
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
                                    page: 1,
                                    "per-page": DefaultPerPage,
                                    metric_filter:
                                      metrics_filter_obj?.length > 0
                                        ? JSON.stringify(metrics_filter_obj)
                                        : [],
                                  };
                                  set_all_filters({
                                    ...all_filters,
                                    page: 1,
                                    "per-page": DefaultPerPage,
                                  });
                                  setLoading(true);
                                  GetKeywordList({
                                    ...apiObj,
                                    start_date: dayjs(
                                      all_filters?.start_date?.$d
                                    ).format("YYYY-MM-DD"),
                                    end_date: dayjs(
                                      all_filters?.end_date?.$d
                                    ).format("YYYY-MM-DD"),
                                    metric_filter:
                                      metrics_filter_obj?.length > 0
                                        ? JSON.stringify(metrics_filter_obj)
                                        : [],
                                    order_column: sortOrderColumns,
                                    order_value: sortFilters?.startsWith("-")
                                      ? "SORT_ASC"
                                      : "SORT_DESC",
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
                                  value: "",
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
                          className="btn btn-light-primary btn-sm"
                          disabled={syncBidsLoading}
                          onClick={SyncKeywordBids}
                        >
                          {syncBidsLoading ? (
                            <span
                              className="spinner-border spinner-border-sm me-2"
                              role="status"
                            />
                          ) : (
                            <i className="ki-outline ki-arrows-circle fs-2 me-1" />
                          )}
                          Sync Bids
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
              {/*end::Header*/}
              <MaxBidBar marketplaceId={selected_marketplace} onChanged={refreshList} />
              <div className="separator separator-dashed my-2"></div>
              {/*begin::Body*/}
              <div className="card-body py-2">
                {/*begin::Table container*/}
                {initialLoading ? (
                  <TableSkeleton columns={columns} rowCount={10} />
                ) : (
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
                        GetKeywordList({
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
                    />
                  </div>
                )}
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
        {campaignView && (
          <CampaignModal
            selectedCamp={selectedCamp}
            show={campaignView}
            onHide={() => setCampaignView(false)}
          />
        )}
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
            clearCacheByPrefix("keyword-list:");
            setLoading(true);
            GetKeywordList({
              ...all_filters,
              marketplace_id: selected_marketplace,
              start_date: dayjs(all_filters?.start_date?.$d).format(
                "YYYY-MM-DD"
              ),
              end_date: dayjs(all_filters?.end_date?.$d).format("YYYY-MM-DD"),
              metric_filter:
                metrics_filter_obj?.length > 0
                  ? JSON.stringify(metrics_filter_obj)
                  : [],
              order_column: sortOrderColumns,
              order_value: sortFilters?.startsWith("-")
                ? "SORT_ASC"
                : "SORT_DESC",
            });
            setbulkOperationType("");
            setSelectedKeyword([]);
            setIsOpenBulkOperationModal(false);
          }}
        />
      )}
    </>
  );
};

export default Keyword;
