import React, { useContext, useEffect, useState } from "react";
import { MakeApiCall } from "../../../../apis/make-api-call";
import {
  ConvertParams,
  DefaultPerPage,
  DisplayNotification,
  GetMarketplaceDropdown,
  getPreferredMarketplaceId,
  GetMarketplaceList,
} from "../../../../config";
import { RecommendationStyle } from "./style";
import {
  Avatar,
  Badge,
  Dropdown,
  Empty,
  message,
  Select,
  Skeleton,
  Spin,
  Tooltip,
} from "antd";
import ProductListModal from "./lib/product-list-modal";
import { GlobalContext } from "../../../../commonContext";
import { Icon } from "@iconify/react/dist/iconify.js";
import dayjs from "dayjs";
import { canLoadPageData } from "../../../../core/auth/subscriptionAccess";

const RecommendationAndAlerts = () => {
  const contextValue = useContext(GlobalContext);
  const [alert_list, set_alert_list] = useState([]);
  const [loading, setLoading] = useState(true);
  const [allProductList, setAllProductList] = useState([]);
  const [totalPage, setTotalPage] = useState(1);
  const [isOpenModal, setIsOpenModal] = useState(false);
  const [isProductListLoading, setIsProductListLoading] = useState(false);
  const [selectedType, setselectedType] = useState("");
  const [activeSubTabs, setActiveSubTabs] = useState(null);
  const [selected_marketplace, set_selected_marketplace] = useState(null);
  const [marketplace_list, set_marketplace_list] = useState([]);
  const [currency_list, set_currency_list] = useState({});
  const [selected_currency_sign, set_selected_currency_sign] = useState("");
  const [notification_list, set_notification_list] = useState("");
  const [notificationLoading, setNotificationLoading] = useState(true);
  const [unreadLoading, setUnreadLoading] = useState(false);
  const [allowApi, setAllowApi] = useState(false);

  const [product_list_filter, set_product_list_filter] = useState({
    // marketplace_id: "ATVPDKIKX0DER",
    page: 1,
    "per-page": DefaultPerPage,
    type: "",
    search: "",
    marketplace_id: null,
  });

  useEffect(() => {
    localStorage.setItem("token_type", "");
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
      set_product_list_filter({
        ...product_list_filter,
        marketplace_id: getPreferredMarketplaceId(marketplace?.marketplace_list),
      });
      GetNotificationList(getPreferredMarketplaceId(marketplace?.marketplace_list));
      GetAlertsList(getPreferredMarketplaceId(marketplace?.marketplace_list));
    } else {
      setLoading(false);
    }
  };

  const GetAlertsList = async (marketplace_id) => {
    setLoading(true);
    const response = await MakeApiCall(
      `recommendation-alerts?marketplace_id=${marketplace_id}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      setLoading(false);
      set_alert_list(response?.data?.data);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };
  const GetNotificationList = async (marketplace_id) => {
    setNotificationLoading(true);
    const response = await MakeApiCall(
      `recommendation-alerts/unread-notification?history_date=${dayjs()?.format(
        "YYYY-MM-DD"
      )}&marketplace_id=${marketplace_id}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      setNotificationLoading(false);
      set_notification_list(response?.data?.data);
    } else {
      setNotificationLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const GetProductList = async (product_list_filter) => {
    const response = await MakeApiCall(
      `recommendation-alerts/product-list${ConvertParams(product_list_filter)}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      message.destroy();
      setAllProductList(response?.data?.data?.records);
      setTotalPage(response?.data?.data?.pagination?.totalCount);
      setIsProductListLoading(false);
      setIsOpenModal(true);
    } else {
      setIsProductListLoading(false);
      message.destroy();
      DisplayNotification("error", "Error", response?.message);
    }
  };

  // Switches sub-tab inside the open product-list modal (e.g. Active/Incomplete/
  // Inactive under "Out of Stock") — resets to page 1 and refetches for the new type.
  const onProductTabChange = (key) => {
    if (!key || key === selectedType) return;
    const apiObj = { ...product_list_filter, page: 1, type: key };
    setselectedType(key);
    set_product_list_filter(apiObj);
    setIsProductListLoading(true);
    message.destroy();
    message.loading("Loading...", 0);
    GetProductList(apiObj);
  };

  const UpdateUnreadNotification = async (data) => {
    setUnreadLoading(true);
    const response = await MakeApiCall(
      `recommendation-alerts/update-unread-notification`,
      `PUT`,
      data,
      true
    );
    if (response?.status) {
      message.destroy();

      setIsProductListLoading(true);
      setUnreadLoading(false);
      GetNotificationList(selected_marketplace);
    } else {
      message.destroy();
      setUnreadLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const data = [
    {
      type: "Out of Stock",
      key_name: "out_of_stock",
      icon: (
        <img src="/assets/media/out-of-stock.png" style={{ width: "30px" }} />
      ),
      color: "#8d2ce1",
      what: "This listing currently has zero units available to sell.",
      why: "Counts listings (SKUs) in your latest Amazon listings report with zero available stock, as Seller Central does. Incomplete listings with zero stock have their own tab but are not counted as out of stock.",
      action: "Open the list and switch between the Active / Incomplete / Inactive tabs to see and resolve each category.",
      // Sub-tabs shown inside the product-list modal — all three read from the
      // same zero-stock dataset, just filtered by listing status server-side.
      // The badge counts Active + Inactive only: an out-of-stock listing shows as
      // "Inactive (Out of Stock)" in Seller Central, while an Incomplete listing is a
      // setup problem, not a stockout — adding it inflated the count vs Seller Central.
      subTabs: [
        { key: "out_of_stock", label: "Active Products" },
        { key: "incomplete_products", label: "Incomplete Products", inBadge: false },
        { key: "inactive_products", label: "Inactive Products" },
      ],
    },
    {
      type: "Non-Advertised",
      key_name: "non_advertised",
      icon: <img src="/assets/media/megaphone.png" style={{ width: "30px" }} />,
      color: "#f2235f",
      what: "This product hasn't received any Sponsored Products ad impressions recently.",
      why: "No SP ad impressions were recorded for this product in the last 30 days.",
      action: "Add this product to an active campaign, or raise its bid/budget so it starts getting traffic.",
    },
    {
      type: "BuyBox Affected Products",
      key_name: "buyBox_affected_products",
      icon: <img src="/assets/media/box.png" style={{ width: "30px" }} />,
      color: "#11b391",
      what: "This product is losing the Buy Box for part of the time.",
      why: "Its Buy Box win percentage has dropped below 100%.",
      action: "Review pricing, stock levels, and fulfillment — ad spend is wasted on clicks when you don't hold the Buy Box.",
    },
    {
      type: "Different SKUs of Same ASINs Not Being Advertised",
      key_name: "diff_sku_of_same_asin",
      icon: <img src="/assets/media/no-ads.png" style={{ width: "30px" }} />,
      color: "#f7981e",
      what: "This ASIN has more than one seller SKU, but not all of them are being advertised.",
      why: "One or more SKU variants under this ASIN currently have no active ad coverage.",
      action: "Add the un-advertised SKU(s) to your campaigns so every variant gets equal visibility.",
    },
    {
      type: "Ineligible Ads",
      key_name: "ineligible_ads",
      icon: (
        <img src="/assets/media/advertisement.png" style={{ width: "30px" }} />
      ),
      color: "#84c64a",
      what: "This product's listing is not eligible to serve ads right now.",
      why: "The listing status is not \"Active\" (e.g. suppressed or inactive).",
      action: "Check Seller Central for listing errors (missing content, policy issues, etc.) and fix them to restore ad eligibility.",
    },
    {
      type: "Campaigns Getting Rejected",
      key_name: "campaigns_rejected",
      icon: <img src="/assets/media/file.png" style={{ width: "30px" }} />,
      color: "#f7981e",
      what: "This campaign is not currently running.",
      why: "The campaign's status is not ENABLED — it may have been rejected or paused by Amazon.",
      action: "Open the campaign in the Advertising Console to see the rejection reason, fix it, and resubmit.",
    },
    {
      type: "Payment/CC Issue in Advertised Account",
      key_name: "payment_billing_notifications",
      icon: (
        <img src="/assets/media/credit-card.png" style={{ width: "30px" }} />
      ),
      color: "#527ca9",
      what: "Amazon has flagged a billing or payment issue on this advertising account.",
      why: "Passed through directly from Amazon's own billing notification for this account.",
      action: "Update the payment method in Amazon Advertising Console to avoid campaigns pausing for non-payment.",
    },
    {
      type: "ACoS Increasing by Higher Margin",
      key_name: "acos_increasing_by_higher_margin",
      icon: <img src="/assets/media/increase.png" style={{ width: "30px" }} />,
      color: "#f2235f",
      what: "Advertising cost of sales (ACoS) has increased significantly.",
      why: "ACoS over the last 14 days is at least 5 percentage points higher than the prior 14-day period.",
      action: "Review bids and search-term performance — lower bids on underperforming keywords/targets to bring ACoS back down.",
    },
    {
      type: "Getting Negative Product Reviews",
      key_name: "negative_product_review",
      icon: <img src="/assets/media/criticism.png" style={{ width: "30px" }} />,
      color: "#4b01e0",
      what: "This product is receiving negative customer reviews.",
      why: "Recent reviews for this product fell at or below a low star rating.",
      action: "Read the reviews to identify quality, listing, or fulfillment issues and address them directly.",
    },
    {
      type: "Negative Seller Feedbacks",
      key_name: "negative_seller_feedbacks",
      icon: <img src="/assets/media/sad.png" style={{ width: "30px" }} />,
      color: "#fc5a15",
      what: "You've received seller feedback rated 3 stars or lower.",
      why: "One or more recent feedback entries have a rating ≤ 3.",
      action: "Review the feedback and resolve the customer's issue — poor seller feedback can hurt account health and Buy Box eligibility.",
    },
    {
      type: "Advertising Performance Reduced (Trend)",
      key_name: "adv_performance_reduced",
      icon: (
        <img
          src="/assets/media/increase_decrease.png"
          style={{ width: "30px", transform: "rotate(90deg)" }}
        />
      ),
      color: "#956aa9",
      what: "Advertising sales have dropped noticeably for this campaign/product.",
      why: "Sales fell more than 20% compared to the prior 14-day period.",
      action: "Investigate recent changes (bids, budget, competition, stock) and adjust your strategy to recover sales.",
    },
    {
      type: "Product Issue Duration (OOS, Suppressed, Blocked, Stranded)",
      key_name: "product_issue_duration",
      icon: <img src="/assets/media/time.png" style={{ width: "30px" }} />,
      color: "#84c64a",
      what: "This product has had an unresolved inventory/listing issue for an extended period.",
      why: "The issue (out of stock, suppressed, blocked, or stranded) has stayed open for more than 3 days.",
      action: "Resolve the underlying issue in Seller Central as soon as possible — the longer it stays open, the more it hurts organic and ad performance.",
    },
    {
      type: "Sales Price Changes",
      key_name: "sales_price_changes",
      icon: <img src="/assets/media/coin.png" style={{ width: "30px" }} />,
      color: "#f2235f",
      what: "This product's price has changed recently.",
      why: "A price change was detected within the last 7 days.",
      action: "Confirm the new price still supports your target ACoS/margin, and adjust bids if needed.",
    },
  ];

  const loadingArr = [1, 2, 3, 4, 5, 6, 7, 8, 9];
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
                  <div className="position-relative me-2">
                    <Dropdown
                      disabled={
                        notification_list?.length === 0 || notificationLoading
                      }
                      trigger={["hover"]}
                      dropdownRender={() => (
                        // <div className="" style={contentStyle}>
                        <div
                          className=""
                          style={{
                            boxShadow: "#5f5f5f4d 0px 4px 10px 2px",
                            background: "var(--color-surface-raised)",
                          }}
                        >
                          <div
                            style={{
                              minHeight: "100px",
                              maxHeight: "400px",
                              minWidth: "400px",
                              // border: "1px solid #E5484D8a",
                              borderRadius: "7px",
                              overflow: "auto",
                              padding: "5px 20px",
                            }}
                          >
                            {notification_list?.length > 0 ? (
                              notification_list?.map((d) => {
                                return (
                                  <div
                                    className="row p-2 mb-5"
                                    style={{
                                      border: "1px solid #634140",
                                      borderRadius: "8px",
                                      background: "#352d2d",
                                      boxShadow: "0px 6px 11px -10px #ef8282",
                                    }}
                                  >
                                    <div className="col-12">
                                      <label className="fw-bold">
                                        {d?.alert_type}
                                      </label>
                                    </div>
                                    <div className="d-flex justify-content-between mt-3">
                                      <div>{d?.total}</div>
                                      <div>
                                        {d?.is_read === "0" &&
                                          (unreadLoading ? (
                                            <Skeleton.Button
                                              size="small"
                                              active
                                            />
                                          ) : (
                                            <label
                                              onClick={() => {
                                                const data = {
                                                  marketplace_id:
                                                    selected_marketplace,
                                                  history_date:
                                                    dayjs().format(
                                                      "YYYY-MM-DD"
                                                    ),
                                                  alert_type: d?.alert_type,
                                                };
                                                UpdateUnreadNotification(data);
                                              }}
                                              className="cursor-pointer"
                                              style={{
                                                textDecoration: "underline",
                                                color: "#667ef7",
                                              }}
                                            >
                                              Mark as read
                                            </label>
                                          ))}
                                      </div>
                                    </div>
                                  </div>
                                );
                              })
                            ) : (
                              <Empty
                                styles={{
                                  image: {
                                    height: 60,
                                  },
                                }}
                                description={
                                  <label>Notification not found</label>
                                }
                              ></Empty>
                            )}
                          </div>
                        </div>
                      )}
                    >
                      <Badge
                        count={
                          notificationLoading ? (
                            <Spin size="small" />
                          ) : (
                            notification_list?.length
                          )
                        }
                        showZero
                      >
                        <Avatar
                          shape="square"
                          size="large"
                          style={{
                            backgroundColor: "#3d3d3d",
                            cursor: "pointer",
                          }}
                        >
                          <Icon
                            icon="mdi:bell-outline"
                            className={`fs-1`}
                            style={{ color: "#ff4d4f" }}
                          />
                        </Avatar>
                      </Badge>
                    </Dropdown>
                  </div>
                </div>
                <div className="card-toolbar">
                  <div class="d-flex flex-stack flex-wrap gap-4">
                    <div className="position-relative me-2">
                      <Select
                        className="w-200px"
                        variant="filled"
                        size="large"
                        placeholder="Select Marketplace"
                        options={GetMarketplaceList(marketplace_list)}
                        value={selected_marketplace}
                        onChange={(e) => {
                          set_selected_marketplace(e);
                          set_selected_currency_sign(currency_list[e]);
                          set_product_list_filter({
                            ...product_list_filter,
                            marketplace_id: e,
                          });
                          setLoading(true);
                          GetAlertsList(e);
                        }}
                      />
                    </div>
                    <div class="position-relative">
                      {/* <Input
                        prefix={
                          <i class="ki-outline ki-magnifier text-gray-800 fs-1"></i>
                        }
                        placeholder="Search by ASIN or SKU"
                        size="large"
                        value={all_filters?.search}
                        onChange={(e) => {
                          set_all_filters({
                            ...all_filters,
                            search: e.target.value,
                          });
                        }}
                        onPressEnter={(e) => {
                          const apiObj = {
                            ...all_filters,
                            search: e.target.value,
                          };
                          setLoading(true);
                          GetCentralLogList(apiObj);
                        }}
                      /> */}
                    </div>
                  </div>
                </div>
              </div>
              {/*end::Header*/}
              {/*begin::Body*/}
              <div className="card-body py-2">
                {/* <div className="row d-flex flex-wrap justify-content-around">
                  {data?.map((d) => {
                    return (
                      <div
                        className="mb-4 "
                        style={{
                          border: "1px solid lightgrey",
                          borderRadius: "10px",
                          width: "350px",
                        }}
                      >
                        <div className="p-5">
                          <div className="d-flex">
                            <div className="symbol symbol-50px me-4">
                              <div
                                className="symbol-label bg-transparent rounded-lg"
                                style={{
                                  border: `1px dashed ${d?.color || "#E5484D"}`,
                                }}
                              >
                                {d?.icon}
                              </div>
                            </div>
                            <div>
                              <div>
                                
                                <span
                                  className="fw-bold fs-5 text-dark"
                                  style={{
                                    textTransform: "capitalize",
                                  }}
                                >
                                  {d?.type}
                                </span>
                              </div>
                              <div>
                                <span className="fs-1 fw-bold text-dark me-2">
                                  {d?.value}
                                </span>
                              </div>
                            </div>
                          </div>
                          <div
                            className="my-2"
                            style={{ borderBottom: "1px solid #e8e8e8" }}
                          ></div>
                          <div className="change">
                            Total Products :
                            <label className="fw-bold" style={{ color: "red" }}>
                              10
                            </label>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div> */}

                <div className="alert alert-warning py-2 px-4 mb-3 fs-7" style={{ borderRadius: 6 }}>
                  <i className="ki-outline ki-information-5 fs-5 me-2 text-warning" />
                  Hover over an alert to see <strong>what it means, why it was generated, and what action to take</strong>.
                </div>
                <div className="separator separator-dashed mb-3" />
                <div className="mt-5">
                  {loading
                    ? loadingArr.map((d) => {
                        return (
                          <>
                            <div className="row mb-5">
                              <Skeleton.Button
                                active
                                block
                                style={{ height: "50px" }}
                              />
                            </div>
                          </>
                        );
                      })
                    : data?.map((d) => {
                        // Rows with sub-tabs (e.g. Out of Stock → Active/Incomplete/Inactive)
                        // show the combined count of the badge-counted sub-tabs (those
                        // without inBadge: false). The row stays clickable while ANY
                        // sub-tab has rows, and the modal opens on the first one that does.
                        const tabCount = (t) => alert_list?.[t.key] || 0;
                        const rowCount = d?.subTabs
                          ? d.subTabs
                              .filter((t) => t?.inBadge !== false)
                              .reduce((sum, t) => sum + tabCount(t), 0)
                          : alert_list?.[d?.key_name] || 0;
                        const openableCount = d?.subTabs
                          ? d.subTabs.reduce((sum, t) => sum + tabCount(t), 0)
                          : rowCount;
                        return (
                          <>
                            <div
                              className="row cursor-pointer"
                              onClick={() => {
                                if (openableCount > 0) {
                                  const initialType = d?.subTabs
                                    ? (d.subTabs.find((t) => tabCount(t) > 0) || d.subTabs[0]).key
                                    : d?.key_name;
                                  const apiObj = {
                                    ...product_list_filter,
                                    page: 1,
                                    type: initialType,
                                    // Fresh alert type — don't carry over a search
                                    // term typed while looking at a different one.
                                    search: "",
                                  };
                                  setselectedType(initialType);
                                  setActiveSubTabs(d?.subTabs || null);
                                  set_product_list_filter(apiObj);
                                  setIsProductListLoading(true);
                                  message.destroy();
                                  message.loading("Loading...", 0);
                                  GetProductList(apiObj);
                                } else {
                                  message.destroy();
                                  message.info("No Products Found");
                                }
                              }}
                              style={{
                                pointerEvents: isProductListLoading
                                  ? "none"
                                  : "auto",
                              }}
                            >
                              <div className="col-6 d-flex align-items-center">
                                <div
                                  className="icon"
                                  style={{ color: d?.color }}
                                >
                                  <div className="symbol symbol-50px me-4">
                                    <div
                                      className="symbol-label bg-transparent rounded-lg"
                                      style={{
                                        border: `1px dashed ${
                                          d?.color || "#E5484D"
                                        }`,
                                      }}
                                    >
                                      {d?.icon}
                                    </div>
                                  </div>
                                </div>
                                <div
                                  className="popoverActionIconTwoLine fs-4 text-gray-800"
                                  style={{
                                    wordBreak: "break-word",
                                    fontWeight: "500",
                                    textTransform: "capitalize",
                                  }}
                                >
                                  <Tooltip
                                    title={
                                      <div style={{ maxWidth: 320 }}>
                                        <div className="mb-1"><strong>What:</strong> {d?.what}</div>
                                        <div className="mb-1"><strong>Why:</strong> {d?.why}</div>
                                        <div><strong>Action:</strong> {d?.action}</div>
                                      </div>
                                    }
                                  >
                                    <span>
                                      {d?.type}{" "}
                                      <i className="ki-outline ki-information-5 fs-6 text-muted" />
                                    </span>
                                  </Tooltip>
                                </div>
                              </div>
                              <div className="col-6 justify-content-center d-flex align-items-center">
                                <div
                                  className="value fs-4"
                                  style={{
                                    background: rowCount ? "#434343" : "",
                                    padding: rowCount ? "4px 10px" : "",
                                    borderRadius: rowCount ? "4px" : "",
                                  }}
                                >
                                  {rowCount}
                                </div>
                              </div>
                            </div>
                            <div className="separator separator-dashed my-3" />
                          </>
                        );
                      })}
                </div>

                {/* <RecommendationStyle>
                  <div className="row">
                    {loading
                      ? loadingArr.map((d) => {
                          return (
                            <>
                              <div
                                style={{ width: "285px" }}
                                className="my-4 mx-2"
                              >
                                <Skeleton.Button
                                  active
                                  block
                                  style={{ height: "130px" }}
                                />
                              </div>
                            </>
                          );
                        })
                      : data.map(
                          (item) =>
                            alert_list?.[item?.key_name] > 0 && (
                              <>
                                <div className="col-6 col-md-4 col-lg-3 col-xl-3 mb-5">
                                  <div
                                    onClick={() => {
                                      if (alert_list?.[item?.key_name] > 0) {
                                        const apiObj = {
                                          ...product_list_filter,
                                          type: item?.key_name,
                                        };
                                        set_product_list_filter(apiObj);
                                        setIsProductListLoading(true);
                                        message.destroy();
                                        message.loading("Loading...", 0);
                                        GetProductList(apiObj);
                                      }
                                    }}
                                    className={`card ${item?.type} ${item?.key_name}`}
                                    style={{
                                      pointerEvents: isProductListLoading
                                        ? "none"
                                        : "auto",
                                    }}
                                  >
                                    <div
                                      className="d-flex align-items-start fs-4"
                                      style={{
                                        height: "50px",
                                        width: "100%",
                                        fontWeight: "500",
                                        color: "#575757",
                                        textTransform: "capitalize",
                                      }}
                                    >
                                      <Tooltip title={item?.type}>
                                        <span
                                          className="popoverActionIconTwoLine"
                                          style={{ wordBreak: "break-word" }}
                                        >
                                          {item?.type}
                                        </span>
                                      </Tooltip>
                                    </div>
                                    <div
                                      className="d-flex align-items-center justify-content-between"
                                      style={{
                                        width: "100%",
                                      }}
                                    >
                                      <div className="value">
                                        {alert_list?.[item?.key_name] || 0}
                                      </div>
                                      <div
                                        className="icon"
                                        style={{ color: item?.color }}
                                      >
                                        <div className="symbol symbol-50px me-4">
                                          <div
                                            className="symbol-label bg-transparent rounded-lg"
                                            style={{
                                              border: `1px dashed ${
                                                item?.color || "#E5484D"
                                              }`,
                                            }}
                                          >
                                            {item?.icon}
                                          </div>
                                        </div>
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              </>
                            )
                        )}
                  </div>
                </RecommendationStyle> */}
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
        <ProductListModal
          show={isOpenModal}
          onHide={() => {
            setIsOpenModal(false);
            setselectedType("");
            setActiveSubTabs(null);
          }}
          data={allProductList}
          all_filters={product_list_filter}
          set_all_filters={set_product_list_filter}
          GetProductList={GetProductList}
          totalPage={totalPage}
          loading={isProductListLoading}
          setLoading={setIsProductListLoading}
          selectedType={selectedType}
          subTabs={activeSubTabs}
          onTabChange={onProductTabChange}
        />
      )}
    </>
  );
};

export default RecommendationAndAlerts;
