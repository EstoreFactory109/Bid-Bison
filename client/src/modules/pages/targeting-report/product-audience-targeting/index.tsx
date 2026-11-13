import { Input, Popover, Select, Table, Tag } from "antd";
import React, { useContext, useEffect, useRef, useState } from "react";
import dayjs from "dayjs";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { GlobalContext } from "../../../../commonContext";
import EsfTable from "../../../../component/esf-table";
import Pagination from "../../../../component/esf-table/lib/pagination";
import NoDataTable from "../../../../component/no-data-table";
import RangePickerESF from "../../../../component/range-picker";
import AttributionToggle from "../../../../component/attribution-toggle";
import { useAttributionWindow } from "../../../../core/attribution/attributionWindow";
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
import { canLoadPageData } from "../../../../core/auth/subscriptionAccess";
import { getCached, setCached } from "../../../../utils/api-cache";
import { formatTargetingText } from "../../../../utils/targeting-text";
import AmazonSetBid, { isAmazonSetBid } from "../../../../component/amazon-set-bid/amazon-set-bid";

// Product & Audience Targeting: every non-keyword target with its performance over the
// selected range — Sponsored Products product/category targets and auto-targeting groups
// (close-match, loose-match, substitutes, complements), plus Sponsored Display product and
// audience targets (views=, purchases=, audience=). Keywords live on the Keyword Report.
// Until this page was rebuilt it called `report/product-list` and showed the seller's
// listing catalogue (a carry-over from the legacy app), not targeting data.

const TARGET_TYPE_LABEL = {
  AUTO: "Auto",
  PRODUCT: "Product",
  CATEGORY: "Category",
  AUDIENCE: "Audience",
};
const TARGET_TYPE_COLOR = {
  AUTO: "blue",
  PRODUCT: "gold",
  CATEGORY: "cyan",
  AUDIENCE: "magenta",
};
const MATCH_TYPE_LABEL = {
  TARGETING_EXPRESSION_PREDEFINED: "Auto targeting",
  TARGETING_EXPRESSION: "Manual targeting",
};

const ProductAudienceTargeting = () => {
  const contextValue = useContext(GlobalContext);
  const getProfileId = () => {
    const acc = safeJsonParse(contextValue?.data?.selected_account);
    return acc?.credential_type === "Advertising-API" ? acc?.profile_id : undefined;
  };
  const [loading, setLoading] = useState(true);
  const [list, set_list] = useState([]);
  const [totalPage, setTotalPage] = useState(1);
  const [sum_data, set_sum_data] = useState<any>({});
  const [selected_marketplace, set_selected_marketplace] = useState(null);
  const [marketplace_list, set_marketplace_list] = useState([]);
  const [currency_list, set_currency_list] = useState({});
  const [selected_currency_sign, set_selected_currency_sign] = useState("");
  const [allowApi, setAllowApi] = useState(false);
  const [sortFilters, setSortFilters] = useState("");
  const [sortOrderColumns, setSortOrderColumns] = useState("");

  const [all_filters, set_all_filters] = useState<any>({
    page: 1,
    "per-page": DefaultPerPage,
    search: "",
    marketplace_id: null,
    campaign_type: null,
    target_type: null,
    state: null,
    start_date: dayjs().subtract(30, "d"),
    end_date: dayjs().subtract(1, "d"),
  });

  // Filter state → query params (dates formatted, current sort and account applied).
  const toApiParams = (filters, sort = sortFilters, sortCol = sortOrderColumns) => ({
    ...filters,
    profile_id: getProfileId(),
    start_date: dayjs(filters?.start_date).format("YYYY-MM-DD"),
    end_date: dayjs(filters?.end_date).format("YYYY-MM-DD"),
    order_column: sort ? sortCol : "",
    order_value: sort?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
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
    GetTargetingList(toApiParams({ ...all_filters, marketplace_id: selected_marketplace }));
  }, [attributionWindow]);

  const GetMarketplace = async () => {
    const marketplace = await GetMarketplaceDropdown();
    if (marketplace?.marketplace_list?.length > 0) {
      const preferredId = getPreferredMarketplaceId(marketplace?.marketplace_list);
      set_marketplace_list(marketplace?.marketplace_list);
      set_selected_marketplace(preferredId);
      set_currency_list(marketplace?.currency_list);
      set_selected_currency_sign(marketplace?.currency_list[preferredId]);
      const next = { ...all_filters, marketplace_id: preferredId };
      set_all_filters(next);
      GetTargetingList(toApiParams(next));
    } else {
      setLoading(false);
    }
  };

  const GetTargetingList = async (params) => {
    setLoading(true);
    const cacheKey = `product-audience-list:${JSON.stringify(params)}`;
    const cached = getCached(cacheKey);
    if (cached) {
      set_list(cached?.records || []);
      setTotalPage(cached?.pagination?.totalCount);
      set_sum_data(cached?.sum_of_column_data || {});
      setLoading(false);
      return;
    }
    const response = await MakeApiCall(
      `targeting/product-audience-list${ConvertParams(params)}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      setCached(cacheKey, response?.data);
      set_list((response?.data as any)?.records || []);
      setTotalPage((response?.data as any)?.pagination?.totalCount);
      set_sum_data((response?.data as any)?.sum_of_column_data || {});
      setLoading(false);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  // Apply a filter change: back to page 1, then reload.
  const applyFilters = (patch) => {
    const next = { ...all_filters, page: 1, "per-page": all_filters?.["per-page"], ...patch };
    set_all_filters(next);
    GetTargetingList(toApiParams(next));
  };

  const onPageNo = (e) => {
    window.scrollTo({ top: 0, behavior: "smooth" });
    const next = { ...all_filters, page: e };
    set_all_filters(next);
    GetTargetingList(toApiParams(next));
  };

  const onPerPage = (e) => {
    window.scrollTo({ top: 0, behavior: "smooth" });
    const next = { ...all_filters, page: 1, "per-page": e };
    set_all_filters(next);
    GetTargetingList(toApiParams(next));
  };

  const money = (val) => (
    <span>
      {selected_currency_sign}
      {NumberWithCommas(val || 0)}
    </span>
  );

  const columns = [
    {
      title: "#",
      width: 60,
      fixed: "left",
      render: (_: unknown, __: unknown, i: number) =>
        (all_filters?.page - 1) * all_filters?.["per-page"] + i + 1,
    },
    {
      title: "Targeting",
      dataIndex: "targeting",
      key: "targeting",
      width: 260,
      sortOn: true,
      render: (text) => (
        <Popover content={<div style={{ maxWidth: 400 }}>{text}</div>} placement="bottom">
          <span className="fw-bold popoverActionIconSingleLine">{formatTargetingText(text) || "-"}</span>
        </Popover>
      ),
    },
    {
      title: "Target Type",
      dataIndex: "target_type",
      key: "target_type",
      width: 130,
      sortOn: true,
      render: (text) =>
        text ? (
          <Tag className="fw-bold" color={TARGET_TYPE_COLOR[text] || "default"}>
            {TARGET_TYPE_LABEL[text] || text}
          </Tag>
        ) : (
          "-"
        ),
    },
    {
      title: "Match Type",
      dataIndex: "match_type",
      key: "match_type",
      width: 160,
      sortOn: true,
      render: (text) => MATCH_TYPE_LABEL[text] || text || "-",
    },
    {
      title: "Campaign",
      dataIndex: "campaign_name",
      key: "campaign_name",
      width: 260,
      sortOn: true,
      render: (text) => (
        <Popover content={<div style={{ maxWidth: 400 }}>{text}</div>} placement="bottom">
          <span className="popoverActionIconSingleLine">{text || "-"}</span>
        </Popover>
      ),
    },
    {
      title: "Campaign Type",
      dataIndex: "campaign_type",
      key: "campaign_type",
      width: 170,
      sortOn: true,
      render: (text) => (
        <Tag className="fw-bold" color={text === "SPONSORED_PRODUCTS" ? "gold" : "green"}>
          {text}
        </Tag>
      ),
    },
    {
      title: "Ad Group",
      dataIndex: "ad_group_name",
      key: "ad_group_name",
      width: 200,
      sortOn: true,
      render: (text) => text || "-",
    },
    {
      title: "State",
      dataIndex: "state",
      key: "state",
      width: 110,
      sortOn: true,
      render: (text) => text || "-",
    },
    {
      title: "Bid",
      dataIndex: "bid",
      key: "bid",
      width: 100,
      sortOn: true,
      render: (val, record) =>
        // Amazon sets this SD bid (cost control rule).
        isAmazonSetBid(record) ? (
          <AmazonSetBid goalCpc={record?.goal_cpc} currency={selected_currency_sign} />
        ) : val != null ? (
          money(val)
        ) : (
          "-"
        ),
    },
    {
      title: "Impressions",
      dataIndex: "impressions",
      key: "impressions",
      width: 130,
      sortOn: true,
      render: (val) => NumberWithCommas(val || 0),
    },
    {
      title: "Clicks",
      dataIndex: "clicks",
      key: "clicks",
      width: 100,
      sortOn: true,
      render: (val) => NumberWithCommas(val || 0),
    },
    {
      title: "CTR",
      dataIndex: "CTR",
      key: "CTR",
      width: 100,
      sortOn: true,
      render: (val) => `${NumberWithCommas(val || 0)}%`,
    },
    {
      title: "Spend",
      dataIndex: "spend",
      key: "spend",
      width: 120,
      sortOn: true,
      render: money,
    },
    {
      title: "CPC",
      dataIndex: "CPC",
      key: "CPC",
      width: 100,
      sortOn: true,
      render: money,
    },
    {
      title: "Sales",
      dataIndex: "sales",
      key: "sales",
      width: 120,
      sortOn: true,
      render: money,
    },
    {
      title: "Orders",
      dataIndex: "orders",
      key: "orders",
      width: 100,
      sortOn: true,
      render: (val) => NumberWithCommas(val || 0),
    },
    {
      title: "ACoS",
      dataIndex: "ACoS",
      key: "ACoS",
      width: 100,
      sortOn: true,
      render: (val) => `${NumberWithCommas(val || 0)}%`,
    },
    {
      title: "ROAS",
      dataIndex: "RoAS",
      key: "RoAS",
      width: 100,
      sortOn: true,
      render: (val) => NumberWithCommas(val || 0),
    },
  ];

  // Totals row: one cell per column, in column order. Ratios come pre-computed from the
  // summed metrics on the server (never a sum of per-row ratios).
  const summaryCells = [
    <label className="fw-bold">Total ({NumberWithCommas(totalPage || 0)})</label>,
    null, null, null, null, null, null, null, null,
    NumberWithCommas(sum_data?.total_impressions || 0),
    NumberWithCommas(sum_data?.total_clicks || 0),
    `${NumberWithCommas(sum_data?.total_CTR || 0)}%`,
    money(sum_data?.total_spend),
    money(sum_data?.total_CPC),
    money(sum_data?.total_sales),
    NumberWithCommas(sum_data?.total_orders || 0),
    `${NumberWithCommas(sum_data?.total_ACoS || 0)}%`,
    NumberWithCommas(sum_data?.total_RoAS || 0),
  ];

  const reloadWithSort = (sort, order_column) => {
    const next = { ...all_filters, page: 1 };
    set_all_filters(next);
    GetTargetingList(toApiParams(next, sort, order_column));
  };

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
                        <i className="ki-outline ki-magnifier text-gray-800 fs-1"></i>
                      }
                      placeholder="Search by ASIN, category or audience"
                      size="large"
                      value={all_filters?.search}
                      onChange={(e) => {
                        set_all_filters({
                          ...all_filters,
                          search: e.target.value,
                        });
                      }}
                      onPressEnter={(e) => {
                        applyFilters({ search: (e.target as HTMLInputElement).value });
                      }}
                    />
                  </div>
                  <AttributionToggle />
                  <div className="position-relative">
                    <RangePickerESF
                      className="ant_common_input w-100 w-250px form-control d-flex"
                      id="pat_date_picker"
                      width={250}
                      size="large"
                      allowClear={false}
                      format={DateFormat}
                      value={[all_filters?.start_date, all_filters?.end_date]}
                      getPopupContainer={(triggerNode) => triggerNode.parentNode}
                      onChange={(e) => {
                        if (!e?.[0] || !e?.[1]) return;
                        applyFilters({ start_date: e[0], end_date: e[1] });
                      }}
                    />
                  </div>
                  <div className="position-relative">
                    <Select
                      className="w-175px"
                      size="large"
                      placeholder="Campaign Type"
                      allowClear
                      options={[
                        { label: "Sponsored Products", value: "SPONSORED_PRODUCTS" },
                        { label: "Sponsored Display", value: "SPONSORED_DISPLAY" },
                      ]}
                      value={all_filters?.campaign_type}
                      onChange={(e) => applyFilters({ campaign_type: e ?? null })}
                    />
                  </div>
                  <div className="position-relative">
                    <Select
                      className="w-150px"
                      size="large"
                      placeholder="Target Type"
                      allowClear
                      options={Object.entries(TARGET_TYPE_LABEL).map(([value, label]) => ({
                        label,
                        value,
                      }))}
                      value={all_filters?.target_type}
                      onChange={(e) => applyFilters({ target_type: e ?? null })}
                    />
                  </div>
                  <div className="position-relative">
                    <Select
                      className="w-150px"
                      size="large"
                      placeholder="State"
                      allowClear
                      options={[
                        { label: "Enabled", value: "ENABLED" },
                        { label: "Paused", value: "PAUSED" },
                        { label: "Archived", value: "ARCHIVED" },
                      ]}
                      value={all_filters?.state}
                      onChange={(e) => applyFilters({ state: e ?? null })}
                    />
                  </div>
                </div>
                <div className="card-toolbar">
                  <div className="d-flex flex-stack flex-wrap gap-4">
                    <div className="position-relative me-2">
                      <Select
                        className="w-200px"
                        size="large"
                        placeholder="Select Marketplace"
                        options={GetMarketplaceList(marketplace_list)}
                        value={selected_marketplace}
                        onChange={(e) => {
                          set_selected_marketplace(e);
                          set_selected_currency_sign(currency_list[e]);
                          applyFilters({ marketplace_id: e });
                        }}
                      />
                    </div>
                  </div>
                </div>
              </div>
              {/*end::Header*/}
              {/*begin::Body*/}
              <div className="card-body py-2">
                {/*begin::Table container*/}
                <div className="table-responsive">
                  {loading && list?.length === 0 ? (
                    <NoDataTable columns={columns} type="loading" />
                  ) : list?.length > 0 ? (
                    <EsfTable
                      columns={columns}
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
                      onSortChange={(sort, _page, _size, order_column) =>
                        reloadWithSort(sort, order_column)
                      }
                      summary={() => (
                        <Table.Summary fixed>
                          <Table.Summary.Row>
                            {summaryCells.map((cell, i) => (
                              <Table.Summary.Cell index={i} key={i}>
                                {cell}
                              </Table.Summary.Cell>
                            ))}
                          </Table.Summary.Row>
                        </Table.Summary>
                      )}
                    />
                  ) : (
                    <>
                      <NoDataTable columns={columns} type="no-data" />
                    </>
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
    </>
  );
};

export default ProductAudienceTargeting;
