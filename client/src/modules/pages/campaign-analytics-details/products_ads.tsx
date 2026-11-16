import React, { useState } from "react";
import dayjs from "dayjs";
import {
  DateFormat,
  DefaultPerPage,
  DisplayNotification,
  GetMarketplaceList,
  NumberWithCommas,
} from "../../../config";
import { MakeApiCall } from "../../../apis/make-api-call";
import RangePickerESF from "../../../component/range-picker";
import AttributionToggle from "../../../component/attribution-toggle";
import {
  Alert,
  Button,
  Input,
  Popover,
  Select,
  Switch,
  Table,
  Tag,
  message,
} from "antd";
import NoDataTable from "../../../component/no-data-table";
import EsfTable from "../../../component/esf-table";
import Pagination from "../../../component/esf-table/lib/pagination";
import { metrics_filter } from "../../../config";
import TableSkeleton from "../../../component/table-skeleton";
import { clearCacheByPrefix } from "../../../utils/api-cache";
import { advertisingProfileId } from "../../../utils/profile-id";
import { useReportList } from "../../../core/report/useReportList";

const PRODUCT_ADS_PATH = "advertising/product-analytics/ads";

const ProductAdsList = (props) => {
  const { selctedCampaignData, isVisible, setIsVisible } = props;
  const [sum_of_products_ads, set_sum_of_products_ads] = useState({});
  // Metrics Filter popover
  const [isOpenMetricsPopover, setIsOpenMetricsPopover] = useState(false);
  const {
    contextValue,
    loading,
    initialLoading,
    list,
    setList: set_list,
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
    onPageNo,
    onPerPage,
  } = useReportList<any>({
    path: PRODUCT_ADS_PATH,
    cachePrefix: PRODUCT_ADS_PATH,
    initialFilters: {
      page: 1,
      "per-page": DefaultPerPage,
      marketplace_id: null,
      search: "",
      start_date: dayjs().subtract(30, "d"),
      end_date: dayjs().subtract(1, "d"),
    },
    initExtra: { campaign_id: selctedCampaignData?.campaign_id },
    sortKey: "order_key",
    metrics: true,
    resetPerPageOnFilter: true,
    notifyErrors: false,
    // The three free-text boxes search as the seller types (one shared debounce), not
    // on Enter alone: with no search button beside them, waiting must do something.
    debounceSearch: ["search", "ad_group_name", "campaign_name"],
    onData: (data) => set_sum_of_products_ads(data?.product_ads_sum_data),
  });
  // Ad id currently being toggled on Amazon — keeps that one row's switch busy and
  // disabled without locking the rest of the table.
  const [updatingAdId, setUpdatingAdId] = useState(null);
  // Which row has the scope chooser open, and the counts fetched for it.
  const [openScopeFor, setOpenScopeFor] = useState(null);
  const [skuScope, setSkuScope] = useState(null);
  const [skuScopeLoading, setSkuScopeLoading] = useState(false);

  // The state control belongs on the standalone Product Ads List only. The same file
  // also renders inside a campaign and inside a portfolio, where the list is already
  // filtered to one campaign — offering a whole-SKU action there would act far outside
  // the campaign the user is looking at, which is exactly the confusion to avoid.
  const showStateControl = !selctedCampaignData?.campaign_id;

  const getProfileId = () => advertisingProfileId(contextValue?.data?.selected_account);

  // Pause or enable ONE advertised product. Amazon's narrowest lever: it silences this
  // SKU in this ad group only — the same SKU advertised in another ad group keeps
  // running, which is why the confirmation names the ad group it is about to affect.
  const UpdateProductAdState = async (record, nextState) => {
    setUpdatingAdId(record?.ad_id);
    message.destroy();
    message.loading("Updating on Amazon...", 0);
    const response = await MakeApiCall(
      `advertising/product-ads/${record?.ad_id}/status`,
      "put",
      {
        marketplace_id: selected_marketplace,
        profile_id: getProfileId(),
        state: nextState,
        campaign_id: record?.campaign_id,
        ad_group_id: record?.ad_group_id,
        asin: record?.asin,
        sku: record?.sku,
      },
      true,
      false
    );
    message.destroy();
    setUpdatingAdId(null);

    if (response?.status) {
      // The backend only returns success once Amazon has confirmed AND our own row is
      // written, so the new state can be shown straight away instead of refetching.
      set_list((prev) =>
        prev?.map((row) =>
          row?.ad_id === record?.ad_id
            ? { ...row, product_ads_state: nextState }
            : row
        )
      );
      // The list is cached for five minutes; without this, paging away and back would
      // replay the pre-toggle state and make the change look like it was lost.
      clearCacheByPrefix(PRODUCT_ADS_PATH);
      DisplayNotification(
        "success",
        "Updated Successfully",
        nextState === "PAUSED"
          ? "Product ad paused on Amazon."
          : "Product ad enabled on Amazon."
      );
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  // How far a whole-SKU action would reach. Fetched when the user opens the choice
  // rather than carried on every row: the count is a per-ASIN aggregate over the whole
  // report, which is far too expensive to compute twenty times per page.
  const GetSkuScope = async (record) => {
    setSkuScope(null);
    setSkuScopeLoading(true);
    const response = await MakeApiCall(
      `advertising/product-ads/sku-scope?marketplace_id=${selected_marketplace}&asin=${record?.asin}`,
      "get",
      null,
      true
    );
    setSkuScopeLoading(false);
    if (response?.status) setSkuScope((response?.data as any)?.data ?? null);
  };

  // Pause or enable EVERY ad for this SKU in this marketplace. Amazon has no SKU switch,
  // so the backend resolves the ASIN to its product ads and sends them as one bulk call.
  const UpdateSkuState = async (record, nextState) => {
    setUpdatingAdId(record?.ad_id);
    message.destroy();
    message.loading("Updating all ads for this SKU on Amazon...", 0);
    const response = await MakeApiCall(
      "advertising/product-ads/sku-status",
      "put",
      {
        marketplace_id: selected_marketplace,
        profile_id: getProfileId(),
        asin: record?.asin,
        state: nextState,
      },
      true,
      false
    );
    message.destroy();
    setUpdatingAdId(null);
    setOpenScopeFor(null);

    if (response?.status) {
      const data = (response?.data as any)?.data;
      // Every row for this ASIN moves, not just the one that was clicked — but only the
      // ads the backend actually changed. An ad it deliberately left alone (paused by
      // hand) must not appear to have flipped.
      if (data?.applied > 0) {
        set_list((prev) =>
          prev?.map((row) =>
            row?.asin === record?.asin &&
            !(nextState === "ENABLED" && row?.product_ads_state === "PAUSED" && row?.ad_id !== record?.ad_id)
              ? { ...row, product_ads_state: nextState }
              : row
          )
        );
      }
      clearCacheByPrefix(PRODUCT_ADS_PATH);
      // The backend's message carries the counts ("88 ads paused, 2 left unchanged"),
      // which is the part the user needs in order to trust what just happened.
      DisplayNotification(
        "success",
        "Updated Successfully",
        response?.message ?? "SKU updated on Amazon."
      );
      // Numbers on screen are now stale; the next open re-reads them.
      setSkuScope(null);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const columns = [
    {
      title: "Product",
      dataIndex: "item_name",
      key: "item_name",
      fixed: "left",
      sortOn: true,
      render: (text, record) => (
        <div className="d-flex align-items-center border border-dashed border-gray-300 p-3 rounded bdr-left-user1">
          <div className="symbol symbol-60px overflow-hidden me-3 shadow-sm">
            <img src={record?.image_url} />
          </div>
          <div className="d-flex flex-column">
            <Popover
              content={
                <div
                  style={{
                    height: "max-content",
                    maxWidth: "400px",
                  }}
                >
                  {record?.item_name}
                </div>
              }
              placement="bottom"
            >
              <span
                className="text-gray-900 mb-1 fw-bolder popoverActionIconSingleLine fs-6"
                style={{ width: "300px" }}
              >
                {record?.item_name}
              </span>
            </Popover>

            <div>
              <span
                className="fs-7 cursor-pointer"
                // onClick={() => {
                //   window.open(`https://www.amazon.com/dp/${record?.asin1}`);
                // }}
              >
                <b>ASIN:</b>{" "}
                <span className="text-primary">{record?.asin}</span>
              </span>{" "}
              |
              <span className="fs-7">
                <b>SKU:</b> <span className="text-primary">{record?.sku}</span>
              </span>
            </div>
          </div>
        </div>
      ),
      width: 300,
    },
    {
      title: "Parent ASIN",
      dataIndex: "parent_asin",
      key: "parent_asin",
      render: (v) => v || "-",
    },
    {
      title: "List Price",
      dataIndex: "price",
      key: "price",
      sortOn: true,
      width: 130,
      render: (text, record) => {
        return (
          <span>
            {selected_currency_sign}
            {text}
          </span>
        );
      },
    },

    {
      // Renamed from "Product Ad State": this never showed a state, it shows whether the
      // product is in a campaign at all. The real per-ad state is the column below.
      title: "Advertising Status",
      width: 150,
      render: (record) =>
        record?.campaign_name ? (
          <Tag className="fw-bold" color={"#4e8935"}>
            Advertised
          </Tag>
        ) : (
          <Tag className="fw-bold" color={"#574e21"}>
            Non Advertised
          </Tag>
        ),
    },
    ...(showStateControl
      ? [
          {
            title: "Ad State",
            dataIndex: "product_ads_state",
            key: "product_ads_state",
            width: 210,
            render: (text, record) => {
              // Non-advertised products have no ad on Amazon, so there is nothing to toggle.
              if (!record?.ad_id) return "-";

              const isEnabled = text === "ENABLED";
              const nextState = isEnabled ? "PAUSED" : "ENABLED";
              const isUpdating = updatingAdId === record?.ad_id;

              // Amazon gates serving at all three levels, and pausing a parent does not
              // change the child's own state — so an ad can read ENABLED while its
              // campaign is paused and it serves nothing. Naming the level that is
              // actually holding it is the only honest way to show this.
              const blockedBy =
                record?.campaign_status && record.campaign_status !== "ENABLED"
                  ? "campaign"
                  : record?.ad_group_state && record.ad_group_state !== "ENABLED"
                  ? "ad group"
                  : null;

              const scopeOpen = openScopeFor === record?.ad_id;

              return (
                <div className="d-flex align-items-center gap-2">
                  <Popover
                    open={scopeOpen}
                    trigger="click"
                    placement="left"
                    onOpenChange={(open) => {
                      setOpenScopeFor(open ? record?.ad_id : null);
                      if (open) GetSkuScope(record);
                    }}
                    title={isEnabled ? "Pause this product" : "Enable this product"}
                    content={
                      <div style={{ maxWidth: "340px" }}>
                        <div className="mb-3">
                          <button
                            className="btn btn-sm btn-primary w-100"
                            onClick={() => {
                              setOpenScopeFor(null);
                              UpdateProductAdState(record, nextState);
                            }}
                          >
                            {isEnabled ? "Pause" : "Enable"} in this ad group only
                          </button>
                          <div className="fs-8 text-muted mt-1">
                            Ad group <b>{record?.ad_group_name || "-"}</b>
                            {record?.campaign_name ? (
                              <>
                                {" "}· campaign <b>{record?.campaign_name}</b>
                              </>
                            ) : null}
                          </div>
                        </div>

                        <div className="separator separator-dashed my-2" />

                        <div>
                          <button
                            className="btn btn-sm btn-light-danger w-100"
                            disabled={skuScopeLoading || !skuScope?.total_ads}
                            onClick={() => UpdateSkuState(record, nextState)}
                          >
                            {isEnabled ? "Pause" : "Enable"} this SKU everywhere
                            {skuScope?.total_ads ? ` (${skuScope.total_ads} ads)` : ""}
                          </button>
                          <div className="fs-8 text-muted mt-1">
                            {skuScopeLoading ? (
                              "Counting ads for this SKU…"
                            ) : skuScope ? (
                              <>
                                <b>{record?.asin}</b> runs in {skuScope.ad_groups} ad
                                group{skuScope.ad_groups === 1 ? "" : "s"} across{" "}
                                {skuScope.campaigns} campaign
                                {skuScope.campaigns === 1 ? "" : "s"}.
                                {/* Individually paused ads are deliberately left alone by an
                                    enable, so the user is told before, not after. */}
                                {!isEnabled && skuScope.paused_individually > 0 ? (
                                  <>
                                    {" "}
                                    {skuScope.paused_individually} ad
                                    {skuScope.paused_individually === 1 ? "" : "s"} you
                                    paused individually will stay paused.
                                  </>
                                ) : null}
                              </>
                            ) : (
                              "Could not read the ad count for this SKU."
                            )}
                          </div>
                        </div>
                      </div>
                    }
                  >
                    <Switch
                      size="small"
                      checked={isEnabled}
                      loading={isUpdating}
                      disabled={isUpdating || !text}
                    />
                  </Popover>

                  {text ? (
                    <Tag className="fw-bold" color={isEnabled ? "#4e8935" : "#8c6d1f"}>
                      {text}
                    </Tag>
                  ) : (
                    // No state cached yet and Amazon could not be reached for it. Showing
                    // "—" is the honest answer; a default of ENABLED would invite a user
                    // to "pause" something that is already paused.
                    <span className="text-muted">-</span>
                  )}

                  {blockedBy && isEnabled ? (
                    <Popover
                      content={
                        <div style={{ maxWidth: "260px" }}>
                          This ad is enabled, but its {blockedBy} is paused, so it is not
                          serving. Re-enable the {blockedBy} to bring it back.
                        </div>
                      }
                    >
                      <Tag className="fw-bold" color="#8c8c8c">
                        not serving
                      </Tag>
                    </Popover>
                  ) : null}
                </div>
              );
            },
          },
        ]
      : []),
    {
      title: "Ad Group Name",
      dataIndex: "ad_group_name",
      key: "ad_group_name",
      width: 200,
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
      dataIndex: "spend",
      key: "spend",
      width: 100,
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
      width: 100,
      sortOn: true,
      render: (text) => <span className="">{NumberWithCommas(text)}%</span>,
    },
    {
      title: "Cost-per-click (CPC)",
      dataIndex: "CPC",
      key: "CPC",
      width: 220,
      sortOn: true,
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
      width: 220,
      sortOn: true,
      render: (text) => {
        return (
          <span>
            {" "}
            {selected_currency_sign} {NumberWithCommas(text)}
          </span>
        );
      },
    },
    {
      title: "Click-through rate for views (CTR)",
      dataIndex: "CTR",
      key: "CTR",
      width: 300,
      sortOn: true,
      render: (text) => {
        return (
          <span>
            {NumberWithCommas(text)}%
          </span>
        );
      },
    },
    {
      title: "Return on ad spend (ROAS)",
      dataIndex: "RoAS",
      key: "RoAS",
      width: 240,
      sortOn: true,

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
      title: "RoAS per",
      dataIndex: "RoAS_per",
      key: "RoAS_per",
      width: 130,
      sortOn: true,
      render: (text, record) => {
        return <span>{NumberWithCommas(text)}%</span>;
      },
    },
    {
      title: "SPC",
      dataIndex: "SPC",
      key: "SPC",
      width: 120,
      sortOn: true,
      render: (text, record) => {
        return <span>{NumberWithCommas(text)}%</span>;
      },
    },
    {
      title: "SPM",
      dataIndex: "SPM",
      key: "SPM",
      width: 120,
      sortOn: true,
      render: (text, record) => {
        return <span>{NumberWithCommas(text)}%</span>;
      },
    },
    {
      title: "Impressions",
      dataIndex: "impressions",
      key: "impressions",
      width: 130,
      sortOn: true,
      render: (text) => <span className="">{NumberWithCommas(text)}</span>,
    },
    {
      title: "Attributed Sales",
      dataIndex: "sales14d",
      key: "sales14d",
      width: 230,
      sortOn: true,
      render: (text) => (
        <span className="">
          {selected_currency_sign}
          {NumberWithCommas(text)}
        </span>
      ),
    },
    {
      title: "Campaign",
      dataIndex: "campaign_name",
      key: "campaign_name",
      fixed: "left",
      sortOn: true,
      render: (text, record) => (
        <div className="d-flex flex-column">
          <Popover
            content={
              <div
                style={{
                  height: "max-content",
                  maxWidth: "400px",
                }}
              >
                {text}
              </div>
            }
            placement="bottom"
          >
            <span
              className="text-gray-900 mb-1 fw-bolder popoverActionIconSingleLine fs-6"
              style={{ width: "300px" }}
            >
              {text}
            </span>
          </Popover>
          <div className="d-flex flex-column">
            <span
              className="fs-7 cursor-pointer"
              // onClick={() => {
              //   window.open(`https://www.amazon.com/dp/${record?.asin1}`);
              // }}
            >
              <b>Status:</b>{" "}
              <span className="text-primary">{record?.campaign_status}</span>
            </span>{" "}
            <span className="fs-7">
              <b>Campaign Type:</b>{" "}
              <span className="text-primary">{record?.campaign_type}</span>
            </span>
          </div>
        </div>
      ),
      width: 300,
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
                      placeholder="Search by Product Name,ASIN or SKU"
                      className="form-control d-flex w-350px"
                      variant="filled"
                      size="large"
                      value={all_filters?.search}
                      onChange={(e) => {
                        set_all_filters({
                          ...all_filters,
                          search: e.target.value,
                        });
                      }}
                      onPressEnter={(e) => applyFilters({ search: (e.target as HTMLInputElement).value })}
                    />
                  </div>
                </div>
                <div className="card-toolbar">
                  <div class="d-flex flex-stack flex-wrap gap-4">
                    <div className="position-relative">
                      <Input
                        prefix={
                          <i class="ki-outline ki-magnifier text-gray-800 fs-1"></i>
                        }
                        placeholder="Search by Ad Group"
                        className="form-control d-flex w-230px"
                        variant="filled"
                        size="large"
                        value={all_filters?.ad_group_name}
                        onChange={(e) => {
                          set_all_filters({
                            ...all_filters,
                            ad_group_name: e.target.value,
                          });
                        }}
                        onPressEnter={(e) => applyFilters({ ad_group_name: (e.target as HTMLInputElement).value })}
                      />
                    </div>
                    <div className="position-relative">
                      <Input
                        prefix={
                          <i class="ki-outline ki-magnifier text-gray-800 fs-1"></i>
                        }
                        placeholder="Search by Campaign Name"
                        className="form-control d-flex w-230px"
                        variant="filled"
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
                    <AttributionToggle />
                    <div className="position-relative ">
                      <RangePickerESF
                        className="ant_common_input form-control d-flex"
                        id="aalacart_date_picker"
                        size="large"
                        allowClear={false}
                        style={{ width: "250px" }}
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
                        placeholder="Campaign State"
                        options={[
                          { label: "ENABLED", value: "ENABLED" },
                          { label: "PAUSED", value: "PAUSED" },
                        ]}
                        allowClear
                        value={all_filters?.campaign_status}
                        onChange={(e) => applyFilters({ campaign_status: e })}
                      />
                    </div>
                    <div className="position-relative me-2">
                      <Select
                        className="w-200px"
                        size="large"
                        placeholder="Product Ad State"
                        options={[
                          { label: "Advertised", value: "Advertised" },
                          {
                            label: "Non Advertised",
                            value: "Non Advertised",
                          },
                        ]}
                        allowClear
                        value={all_filters?.is_advertised}
                        onChange={(e) => applyFilters({ is_advertised: e })}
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
                  </div>
                </div>
              </div>
              {/*end::Header*/}
              {/* The one thing a user cannot infer from the control itself: a row is one
                  SKU in one ad group, not the SKU. Pausing a row and then seeing the
                  product still spending is the failure this prevents. */}
              {showStateControl ? (
                <div className="px-6 pt-3">
                  <Alert
                    type="warning"
                    showIcon
                    message="Each row is one product in one ad group, pausing it does not stop the same SKU running in other ad groups. Use the toggle to choose: this ad group only, or the SKU everywhere."
                  />
                </div>
              ) : null}
              <div className="separator separator-dashed my-2"></div>
              {/*begin::Body*/}
              <div className="card-body py-2">
                {/*begin::Table container*/}
                <div className="table-responsive">
                  {initialLoading ? (
                    <TableSkeleton columns={columns} />
                  ) : list?.length > 0 ? (
                  <EsfTable
                    columns={columns?.map((d) => ({
                      ...d,
                      // width: d?.title?.length * 13,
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
                    loading={loading}
                    pagination={false}
                    setSortFilters={setSortFilters}
                    sortFilters={sortFilters}
                    setSortOrderColumns={setSortOrderColumns}
                    onSortChange={(sort, _page, _size, order_key) => onSortChange(sort, order_key)}
                    summary={() => (
                      <Table.Summary fixed>
                        <Table.Summary.Row>
                          <Table.Summary.Cell index={0} colSpan={2} fixed="left">
                            <label className="fw-bold fs-5">
                              Total {totalPage} Products
                            </label>
                          </Table.Summary.Cell>
                        </Table.Summary.Row>
                      </Table.Summary>
                    )}
                  />
                  ) : loading ? (
                    // A refetch replaces the rows before the response lands, so search,
                    // filter and sort all flashed "No data" mid-request — which reads as
                    // "nothing matched" at the one moment we do not know yet. EsfTable's
                    // own loading overlay cannot cover it: it is only mounted when there
                    // are already rows to show.
                    <TableSkeleton columns={columns} rowCount={10} />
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

export default ProductAdsList;
