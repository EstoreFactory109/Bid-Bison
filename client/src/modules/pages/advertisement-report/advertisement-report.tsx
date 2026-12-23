import { message, Popover, Select, Skeleton } from "antd";
import dayjs from "dayjs";
import React, { useContext, useEffect, useState } from "react";
import { MakeApiCall } from "../../../apis/make-api-call";
import { GlobalContext } from "../../../commonContext";
import NoData from "../../../component/no-data";
import RangePickerESF, { loadDataStartDate, readSharedRange, saveSharedRange, settleRange, sharedPresetKey } from "../../../component/range-picker";
import ReportPreview, { PreviewRequest } from "./lib/report-preview";
import { getAuthToken } from "../../../core/auth/tokenStorage";
import {
  DateFormat,
  DefaultPerPage,
  DisplayNotification,
  ENDPOINT,
  GetMarketplaceDropdown,
  getPreferredMarketplaceId,
  GetMarketplaceList,
  safeJsonParse,
} from "../../../config";
import { canLoadPageData } from "../../../core/auth/subscriptionAccess";

// Display labels for the report identifiers returned by
// GET /advertisement-report-type (Amazon Ads API report type ids). The raw id
// is still what is sent back to the export endpoint.
const REPORT_TYPE_LABELS: Record<string, string> = {
  spCampaigns: "Sponsored Products – Campaigns",
  spAdvertisedProduct: "Sponsored Products – Advertised Products",
  adGroups: "Sponsored Products – Ad Groups",
  keywords: "Sponsored Products – Keywords",
  spSearchTerm: "Sponsored Products – Search Terms",
  spTargeting: "Sponsored Products – Targeting",
  campaignPlacement: "Sponsored Products – Campaign Placements",
  spPurchasedProduct: "Sponsored Products – Purchased Products",
  sbCampaigns: "Sponsored Brands – Campaigns",
  sbAdGroup: "Sponsored Brands – Ad Groups",
  sbKeywords: "Sponsored Brands – Keywords",
  sbPurchasedProduct: "Sponsored Brands – Purchased Products",
  sdCampaigns: "Sponsored Display – Campaigns",
  sdAdGroup: "Sponsored Display – Ad Groups",
  sdTargeting: "Sponsored Display – Targeting",
  sdAdvertisedProduct: "Sponsored Display – Advertised Products",
  stCampaigns: "Sponsored TV – Campaigns",
  stTargeting: "Sponsored TV – Targeting",
  GET_MERCHANT_LISTINGS_ALL_DATA: "Product Report",
};

// Report type -> export slug, shared by Download and Preview.
const REPORT_URL_MAP: Record<string, string> = {
  spCampaigns:                    "sp-campaigns-report-export",
  spAdvertisedProduct:            "sp-advertised-product-report-export",
  adGroups:                       "sp-ad-group-report-export",
  keywords:                       "sp-keywords-report-export",
  spSearchTerm:                   "sp-search-term-report-export",
  spTargeting:                    "sp-targeting-report-export",
  campaignPlacement:              "sp-campaign-placement-report-export",
  spPurchasedProduct:             "sp-purchased-product-report-export",
  sbCampaigns:                    "sb-campaigns-report-export",
  sbAdGroup:                      "sb-ad-group-report-export",
  sbKeywords:                     "sb-keywords-report-export",
  sbPurchasedProduct:             "sb-purchased-product-report-export",
  sdCampaigns:                    "sd-campaigns-report-export",
  sdAdGroup:                      "sd-ad-group-report-export",
  sdTargeting:                    "sd-targeting-report-export",
  sdAdvertisedProduct:            "sd-advertised-product-report-export",
  stCampaigns:                    "st-campaigns-report-export",
  stTargeting:                    "st-targeting-report-export",
  GET_MERCHANT_LISTINGS_ALL_DATA: "product-report-export",
};

// One line on what each report holds, shown under the type picker.
const REPORT_TYPE_HINTS: Record<string, string> = {
  spCampaigns: "Spend, sales, clicks and ACoS per campaign, per day.",
  spAdvertisedProduct: "Results per advertised product (ASIN / SKU) in each ad group.",
  adGroups: "Results per ad group.",
  keywords: "Results per keyword, with match type and bid.",
  spSearchTerm: "What shoppers typed and the keyword or target that showed your ad.",
  spTargeting: "Results per keyword and product target.",
  campaignPlacement: "Results per placement: top of search, rest of search, product pages.",
  spPurchasedProduct: "Products bought after an ad click, including ones you did not advertise.",
  sbCampaigns: "Spend, sales, clicks and ACoS per Sponsored Brands campaign, per day.",
  sbAdGroup: "Results per Sponsored Brands ad group.",
  sbKeywords: "Results per Sponsored Brands keyword and target.",
  sbPurchasedProduct: "Products bought after a Sponsored Brands ad.",
  sdCampaigns: "Spend, sales, clicks and ACoS per Sponsored Display campaign, per day.",
  sdAdGroup: "Results per Sponsored Display ad group.",
  sdTargeting: "Results per Sponsored Display target or audience.",
  sdAdvertisedProduct: "Results per product advertised in Sponsored Display.",
  stCampaigns: "Spend, sales and views per Sponsored TV campaign, per day.",
  stTargeting: "Results per Sponsored TV target.",
  GET_MERCHANT_LISTINGS_ALL_DATA: "Every listing with its price, quantity and status.",
};

// Tile names come from the server as "sponsored_tv" etc.; capitalising each word made "Tv".
const tileTitle = (raw: string): string =>
  String(raw ?? "")
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bTv\b/g, "TV")
    .replace(/\s+/g, " ")
    .trim();

const AD_TYPE_PREFIXES: Record<string, string> = {
  sp: "Sponsored Products",
  sb: "Sponsored Brands",
  sd: "Sponsored Display",
  st: "Sponsored TV",
};

// Fallback for ids not in the map: "sbSearchTerm" -> "Sponsored Brands – Search
// Term", "GET_FOO_REPORT" -> "Get Foo Report".
const getReportTypeLabel = (name: string): string => {
  if (!name) return "";
  if (REPORT_TYPE_LABELS[name]) return REPORT_TYPE_LABELS[name];
  const titleCase = (s: string) =>
    s
      .replace(/_/g, " ")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .trim();
  const prefix = /^(sp|sb|sd|st)(?=[A-Z])/.exec(name)?.[1];
  if (prefix) {
    return `${AD_TYPE_PREFIXES[prefix]} – ${titleCase(name.slice(prefix.length))}`;
  }
  return titleCase(name);
};

const AdvertisementReport = () => {
  const contextValue = useContext(GlobalContext);
  const getProfileId = () => {
    const acc = safeJsonParse(contextValue?.data?.selected_account);
    return acc?.credential_type === "Advertising-API" ? acc?.profile_id : undefined;
  };

  const { user_data } = contextValue?.data ?? {};

  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(false);
  const [totalPage, setTotalPage] = useState(1);
  const [all_filter, set_all_filter] = useState({
    page: 1,
    "per-page": DefaultPerPage,
  });
  const [marketplace_list, set_marketplace_list] = useState([]);
  const [reportCardListLoading, setReportCardListLoading] = useState(true);
  const [reportCardList, setReportCardList] = useState([]);
  const [allowApi, setAllowApi] = useState(false);
  // const [reportCardList, setReportCardList] = useState([
  //   "sponsored_products",
  //   "sponsored _brand",
  //   "sponsored_display",
  //   "sponsored_tv",
  //   "product_report",
  //   "inventory_report",
  // ]);

  // Opens on the range picked on the Dashboard / Campaign list (shared), else the last 30 days.
  const [dateRange, setDateRange] = useState(() => {
    const shared = readSharedRange();
    return shared
      ? { start_date: shared[0], end_date: shared[1] }
      : { start_date: dayjs().subtract(30, "d"), end_date: dayjs().subtract(1, "d") };
  });
  // Once the account's data range is known, the range ends on the last day whose reports have landed.
  useEffect(() => {
    let live = true;
    loadDataStartDate().then(() => {
      if (!live) return;
      setDateRange((r) => {
        const [start, end] = settleRange([dayjs(r.start_date), dayjs(r.end_date)], sharedPresetKey());
        return start.isSame(dayjs(r.start_date), "day") && end.isSame(dayjs(r.end_date), "day") ? r : { start_date: start, end_date: end };
      });
    });
    return () => { live = false; };
  }, []);
  const [isFileDownload, setIsFileDownload] = useState(false);
  const [selectedReport, setSelectedReport] = useState(null);
  const [selectedMarketplace, setSelectedMarketplace] = useState(null);
  const [preview, setPreview] = useState<PreviewRequest | null>(null);
  // The report card whose options panel is open. Closed when the preview or a download
  // starts: it used to stay on screen over the preview.
  const [openCard, setOpenCard] = useState<string | null>(null);

  // The same query the download sends; the product report has no dates.
  const reportQuery = (slug: string): string => {
    const profileId = getProfileId();
    const parts = [`marketplace_id=${encodeURIComponent(String(selectedMarketplace ?? ""))}`];
    if (slug !== "product-report-export") {
      parts.unshift(
        `start_date=${dayjs(dateRange?.start_date).format("YYYY-MM-DD")}`,
        `end_date=${dayjs(dateRange?.end_date).format("YYYY-MM-DD")}`,
      );
    }
    if (profileId) parts.push(`profile_id=${encodeURIComponent(String(profileId))}`);
    return parts.join("&");
  };

  const openPreview = () => {
    const slug = selectedReport ? REPORT_URL_MAP[selectedReport] : undefined;
    if (!slug) {
      message.error("Please select a valid report type");
      return;
    }
    setOpenCard(null);
    setPreview({ slug, title: getReportTypeLabel(selectedReport), query: reportQuery(slug) });
  };

  useEffect(() => {
    localStorage.setItem("token_type", "");
    const userDataRaw = localStorage.getItem("user_data");
    const userData = safeJsonParse(userDataRaw);
    const stripeStatus = userData?.stripe_status;
    const isAllowed = canLoadPageData(stripeStatus);

    setAllowApi(isAllowed);
    if (!isAllowed) {
      setReportCardListLoading(false);
      return; // Do not call any API on this page
    }
    if (isAllowed) {
      if (contextValue?.data?.user_type == 2) {
        if (localStorage.getItem("sub_user_list")) {
          GetMarketplace();
          // GetReportCardList();
        } else {
          setReportCardListLoading(false);
          setReportCardList([]);
          DisplayNotification("error", "Error", "User not found");
        }
      } else {
        GetMarketplace();
        // GetReportCardList();
      }
    }
  }, [contextValue?.data?.selected_sub_user, contextValue?.data?.selected_account]);

  const GetMarketplace = async () => {
    const marketplace = await GetMarketplaceDropdown();
    if (marketplace?.marketplace_list?.length > 0) {
      const preferredId = getPreferredMarketplaceId(marketplace?.marketplace_list);
      set_marketplace_list(marketplace?.marketplace_list);
      setSelectedMarketplace(preferredId);
      GetReportCardList(preferredId);
    } else {
      setReportCardListLoading(false);
    }
  };

  const GetReportCardList = async (selectedMarketplace) => {
    const response = await MakeApiCall(
      `advertisement-report-type?marketplace_id=${selectedMarketplace}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      const rows: any[] = (response?.data as any)?.data ?? [];
      const groupedEvents = rows.reduce((acc, event) => {
        const { event_type, event_name, marketplace_id } = event;
        if (!acc[event_type]) {
          acc[event_type] = {
            marketplace_id: marketplace_id,
            event_names: [],
          };
        }
        acc[event_type].event_names.push(event_name);
        return acc;
      }, {});
      setReportCardListLoading(false);
      setReportCardList(groupedEvents);
    } else {
      setReportCardListLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const GenerateReport = () => {
    setIsFileDownload(true);
    // Routes are now under /api/v1 and require JWT auth — ENDPOINT already ends with /api/v1/
    const exportBaseUrl = ENDPOINT;
    const data = {
      marketplace_id: selectedMarketplace,
      start_date: dayjs(dateRange?.start_date).format("YYYY-MM-DD"),
      end_date: dayjs(dateRange?.end_date).format("YYYY-MM-DD"),
    };

    // No user id in the URL — identity comes from the JWT token in the Authorization header
    const profileId = getProfileId();
    const profileParam = profileId ? `&profile_id=${profileId}` : '';
    const urlPayload = `start_date=${data?.start_date}&end_date=${data?.end_date}&marketplace_id=${data?.marketplace_id}${profileParam}`;


    const selectedUrl = selectedReport ? REPORT_URL_MAP[selectedReport] : undefined;

    if (!selectedUrl) {
      setIsFileDownload(false);
      message.error("Please select a valid report type");
      return;
    }

    const apiUrl =
      selectedUrl === "product-report-export"
        ? `${exportBaseUrl}${selectedUrl}?marketplace_id=${data?.marketplace_id}${profileParam}`
        : `${exportBaseUrl}${selectedUrl}?${urlPayload}`;

    message.destroy();
    message.loading("Loading...", 0);
    downloadFile(apiUrl);
  };

  function downloadFile(url) {
    // Include the JWT Bearer token so the backend can identify the user securely.
    // For agency users (type 2) the token in storage is already the sub-user token,
    // so the backend will export that sub-user's tenant data.
    const { token } = getAuthToken();
    fetch(url, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((response) => {
        return response.blob();
      })
      .then((blob) => {
        setIsFileDownload(false);
        if (validateBlobFile(blob)) {
          // Create a temporary URL for the blob
          const fileURL = URL.createObjectURL(blob);

          // Create a link element
          const link = document.createElement("a");
          link.href = fileURL;
          link.download = `${selectedReport}_From_${dayjs(
            dateRange?.start_date
          ).format("MMM-DD-YYYY")}_To_${dayjs(dateRange?.end_date).format(
            "MMM-DD-YYYY"
          )}.xlsx`;

          // Simulate a click on the link to initiate the download
          message.destroy();
          link.click();

          // Clean up the temporary URL
          URL.revokeObjectURL(fileURL);
        } else {
          message.destroy();
          handleBlobError(blob);
        }
      })
      .catch(() => {
        setIsFileDownload(false);
        message.destroy();
        message.error("Error in file");
      });
  }

  function validateBlobFile(blob) {
    if (
      blob.type !==
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    ) {
      return false;
    }
    return true;
  }

  const handleBlobError = async (blob) => {
    try {
      console.log(blob, "blob");
      const newBlob = await blob.text();
      message.destroy();
      message.error(newBlob.split(".")?.[0]);
    } catch (error) {
      return "Invalid File";
      // Handle the error accordingly
    }
  };

  // const GetReportList = async (filters) => {
  //   const response = await MakeApiCall(
  //     `advertising/get-campaigns${ConvertParams(filters)}`,
  //     `get`,
  //     null,
  //     true
  //   );
  //   if (response?.status) {
  //     setLoading(false);
  //     setList(response?.data?.records);
  //     setTotalPage(response?.data?.pagination?.totalCount);
  //   } else {
  //     setLoading(false);
  //     DisplayNotification("error", "Error", response?.message);
  //   }
  // };

  // const columns = [
  //   {
  //     title: "Report Type",
  //     dataIndex: "reportType",
  //     key: "reportType",
  //     fixed: "left",
  //     render: (text) => {
  //       return <span className="fw-bold text-primary">{text}</span>;
  //     },
  //   },
  //   {
  //     title: "Date Range",
  //     dataIndex: "dateRange",
  //     key: "dateRange",
  //   },
  //   {
  //     title: "Requested Date",
  //     dataIndex: "requestedDate",
  //     key: "requestedDate",
  //   },
  //   {
  //     title: "Downloaded Date",
  //     dataIndex: "downloadedDate",
  //     key: "downloadedDate",
  //   },
  //   {
  //     title: "Report Status",
  //     dataIndex: "reportStatus",
  //     key: "reportStatus",
  //     fixed: "right",
  //     render: (text) => {
  //       return (
  //         <button className="btn btn-light-primary btn-sm">Download</button>
  //       );
  //     },
  //   },
  // ];
  // const onPageNo = (e) => {
  //   set_all_filter({ ...all_filter, page: e });
  //   setLoading(true);
  //   const apiObj = {
  //     ...all_filter,
  //     page: e,
  //     "per-page": all_filter?.["per-page"],
  //   };
  //   GetReportList(apiObj);
  // };

  // const onPerPage = (e) => {
  //   set_all_filter({ ...all_filter, page: 1, "per-page": e });
  //   setLoading(true);
  //   const apiObj = {
  //     ...all_filter,
  //     page: 1,
  //     "per-page": e,
  //   };
  //   GetReportList(apiObj);
  // };

  // const customUpload = async (props) => {
  //   const { file, onSuccess, onError } = props;
  //   try {
  //     const formData = new FormData();
  //     formData.append("brand_entity_id", "ENTITY2NHGSLZ6H30WJ");
  //     formData.append("asset", file);
  //     formData.append("marketplace_id", "ATVPDKIKX0DER");

  //     const response = await MakeApiCall(
  //       `advertising/create-stores-assets`,
  //       `post`,
  //       formData,
  //       true,
  //       true
  //     );
  //     if (response?.status) {
  //       message.destroy();
  //       message.success("File upload success");
  //     } else {
  //       setLoading(false);
  //       DisplayNotification("error", "Error", response?.message);
  //     }
  //   } catch (error) {
  //     message.destroy();
  //     message.error("Error");
  //   }
  // };

  const loadingArr = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  return (
    <div className="container-fluid" id="kt_content_container">
      <div className="row gy-5 g-xl-5">
        <div className="card card-xxl-stretch mb-5 mb-xl-5 mt-5">
          <div className="card-header border-bottom-0">
            <div className="card-title m-0">
              <h3 className="fw-bold m-0 ">Reports List</h3>
            </div>
            <div className="card-toolbar"></div>
          </div>
          <div className="separator separator-dashed mt-1 mb-3" />
          <div
            className="card-body py-3"
            style={{ height: "700px", overflowY: "scroll" }}
          >
            <div className="row mb-10">
              {/* <div className="col-md-12 mt-5 mb-2">
                <h3 className="fw-bold">Advertising Report</h3>
              </div> */}
              {/* <Upload className="mb-10" customRequest={customUpload}>
                Upload
              </Upload> */}
              {reportCardListLoading ? (
                loadingArr.map((d) => {
                  return (
                    <div className="col-12 col-md-4 col-lg-3 mb-6">
                      <Skeleton.Button
                        active
                        block
                        style={{ height: "100px" }}
                      />
                    </div>
                  );
                })
              ) : Object?.entries(reportCardList)?.length > 0 ? (
                Object?.entries(reportCardList)?.map((d) => {

                  return (
                    <div className="col-12 col-md-4 col-lg-3 mb-6 position-relative cornerCardReport ">
                      <Popover
                        content={
                          <div
                            style={{
                              height: "max-content",
                              maxWidth: "400px",
                            }}
                          >
                            {d?.[0] !== "Inventory Reports" ? (
                              <RangePickerESF
                                className="ant_common_input form-control d-flex text-gray-800"
                                variant="filled"
                                id="ivcsr_date_picker"
                                size="large"
                                allowClear={false}
                                style={{ width: "290px" }}
                                format={DateFormat}
                                value={[
                                  dateRange?.start_date,
                                  dateRange?.end_date,
                                ]}
                                getPopupContainer={(triggerNode) =>
                                  triggerNode.parentNode
                                }
                                onChange={(e) => {
                                  const filters_ = dateRange;
                                  filters_.start_date = e?.[0];
                                  filters_.end_date = e?.[1];
                                  setDateRange({ ...filters_ });
                                  saveSharedRange(e?.[0], e?.[1]);
                                }}
                              />
                            ) : (
                              ""
                            )}

                            <div className="mt-2 w-100">
                              <Select
                                style={{ width: "290px", pointerEvents: 'none' }}
                                size="large"
                                placeholder="Select Marketplace"
                                options={GetMarketplaceList(marketplace_list)}
                                value={selectedMarketplace}
                                open={false}
                                suffixIcon={null}
                              />
                            </div>

                            <Select
                              size="large"
                              variant="filled"
                              placeholder="Select Type"
                              style={{ width: "290px" }}
                              className="mt-2"
                              // Full names in the list: they were cut to "Campaign Pla...".
                              popupMatchSelectWidth={380}
                              optionLabelProp="title"
                              options={d[1]?.event_names?.map((en) => {
                                return {
                                  label: (
                                    <div style={{ whiteSpace: "normal" }}>
                                      <div>{getReportTypeLabel(en)}</div>
                                      {REPORT_TYPE_HINTS[en] ? (
                                        <div className="text-muted fs-8">{REPORT_TYPE_HINTS[en]}</div>
                                      ) : null}
                                    </div>
                                  ),
                                  title: getReportTypeLabel(en),
                                  value: en,
                                };
                              })}
                              onChange={(e) => {
                                setSelectedReport(e);
                              }}
                              allowClear
                            />
                            {selectedReport && REPORT_TYPE_HINTS[selectedReport] ? (
                              <div className="text-muted fs-8 mt-2" style={{ maxWidth: 290 }}>
                                {REPORT_TYPE_HINTS[selectedReport]}
                              </div>
                            ) : null}
                            <div className="text-center d-flex justify-content-center gap-2">
                              <button
                                className="btn btn-light-primary mt-3 btn-sm"
                                onClick={openPreview}
                              >
                                Preview
                              </button>
                              <button
                                className="btn btn-primary mt-3 btn-sm"
                                onClick={() => {
                                  if (selectedReport && REPORT_URL_MAP[selectedReport]) setOpenCard(null);
                                  GenerateReport();
                                }}
                              >
                                Download
                              </button>
                            </div>
                          </div>
                        }
                        placement="bottom"
                        trigger={"click"}
                        open={openCard === d[0]}
                        onOpenChange={(open) => setOpenCard(open ? d[0] : null)}
                      >
                        <div
                          style={{
                            background: "var(--color-app-bg)",
                            padding: "9px 12px",
                            borderRadius: "9px",
                            cursor: "pointer",
                          }}
                        >
                          <div className="d-flex align-items-center ">
                            <div className="symbol symbol-50px me-4">
                              <div className="symbol-label fs-2 fw-semibold  text-gray-100">
                                <i className="ki-duotone ki-document fs-2x text-gray-900">
                                  <span className="path1" />
                                  <span className="path2" />
                                </i>
                              </div>
                            </div>
                            <span className="text-gray-800 text-hover-gray-900 fs-5 fw-bold">
                              {tileTitle(d?.[0])}
                            </span>
                          </div>
                        </div>
                      </Popover>
                    </div>
                  );
                })
              ) : (
                <NoData type="new" />
              )}
            </div>
          </div>
        </div>
      </div>

      {/* <div className="row gy-5 g-xl-5">
        <div className="card card-xxl-stretch mb-5 mb-xl-5 mt-5">
          <div className="card-header pt-5 border-bottom-0">
            <label className="card-title align-items-start flex-column">
              <span className="fw-bold text-dark fs-2">Reports History</span>
            </label>
            <div className="card-toolbar"></div>
          </div>
          <div className="separator separator-dashed mt-1 mb-3" />
          <div className="card-body py-3">
            <div className="table-responsive">
              {loading ? (
                <NoDataTable columns={columns} type="loading" />
              ) : list?.length > 0 ? (
                <EsfTable
                  columns={columns}
                  sticky={{
                    offsetHeader: "10px",
                  }}
                  scroll={{
                    x: "max-content",
                    y: "calc(100vh - 700px)",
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
              pageSize={all_filter?.["per-page"]}
              page={all_filter?.page}
              totalPage={totalPage}
              onPerPage={onPerPage}
              onPageNo={onPageNo}
            />
          </div>
        </div>
      </div> */}
      <ReportPreview request={preview} onClose={() => setPreview(null)} />
    </div>
  );
};

export default AdvertisementReport;
