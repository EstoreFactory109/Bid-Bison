import React, { useState, useEffect } from "react";
import SDSteps from "./lib/steps";

import STVCreateCampaign from "./lib/create_campaign";
import STVAdgroup from "./lib/ad_group";
import STVProducts from "./lib/add_products";
import STVAddSettings from "./lib/add-settings";

import { DefaultPerPage } from "../../../../../config";
import { MakeApiCall } from "../../../../../apis/make-api-call";
import { DisplayNotification, ConvertParams } from "../../../../../config";

import dayjs from "dayjs";
import { withPicks } from "../with-picks";
import TargetingPicker from "../targeting-picker";
import TvVideoUpload from "../tv-video-upload";

const SponsoredTV = (props) => {
  const { setMode, selected_marketplace } = props;
  const [selectedStep, setSelectedStep] = useState("step1");
  const [product_list, set_product_list] = useState([]);
  const [selected_product_list, set_selected_product_list] = useState([]);
  const [targeting_list, set_targeting_list] = useState([]);
  const [selected_targeting_list, set_selected_targeting_list] = useState([]);
  const [totalPage, setTotalPage] = useState(1);

  const [all_data, set_all_data] = useState({
    campaign_ad_type: "SPONSORED_TV",
    state: "PAUSED",
    name: "",
    start_date: dayjs()?.format("YYYY-MM-DD"),
    end_date: dayjs().add(30, "d")?.format("YYYY-MM-DD"),
    daily_budget: "",
    daily_limit: "",
    run_indefinitely: false,

    ad_group: [],

    format_image_video: "image",
    landing_page_option: "Advertis Products",
    choose_store: "YOUR_STORE",
    choose_page: "HOME",

    advertise_name: "",
  });

  const [all_common_hide_show, set_all_common_hide_show] = useState({
    add_items: "search",
    target_type: "browse",
  });
  const [all_filters, set_all_filters] = useState({
    page: 1,
    "per-page": DefaultPerPage,
    search_key: "",
  });

  useEffect(() => {
    GetProductList(all_filters);
    GetTargetingList(all_filters);
  }, []);

  const GetProductList = async (filters) => {
    const response = await MakeApiCall(
      `advertising/new-campaign-creation/product-list${ConvertParams({ ...filters, marketplace_id: selected_marketplace })}`,
      "get",
      null,
      true
    );
    if (response?.status) {
      set_product_list((response?.data as any)?.records ?? []);
      setTotalPage((response?.data as any)?.pagination?.totalCount ?? 0);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const GetTargetingList = async (filters) => {
    const response = await MakeApiCall(
      `advertising/new-campaign-creation/targeting-list${ConvertParams({ ...filters, marketplace_id: selected_marketplace })}`,
      "get",
      null,
      true
    );
    if (response?.status) {
      set_targeting_list((response?.data as any)?.records ?? []);
      setTotalPage((response?.data as any)?.pagination?.totalCount ?? 0);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const [loading, set_loading] = useState(false);

  const CreateSTVCampaign = async () => {
    if (!all_data?.name) {
      DisplayNotification("error", "Error", "Campaign name is required");
      return;
    }
    if (!all_data?.daily_budget || Number(all_data?.daily_budget) <= 0) {
      DisplayNotification("error", "Error", "Daily budget must be greater than 0");
      return;
    }
    if (!selected_marketplace) {
      DisplayNotification("error", "Error", "No marketplace selected");
      return;
    }
    set_loading(true);
    const response = await MakeApiCall(
      "advertising/create-campaign",
      "post",
      {
        marketplace_id: selected_marketplace,
        campaign_data: {
          ...all_data,
          campaign_ad_type: "SPONSORED_TV",
          targeting_type: "MANUAL",
          budget: Number(all_data?.daily_budget),
        },
        // The targets picked in the targeting step go with the ad group (they used to stay on
        // the page). Sponsored TV ads need a video, added in the Amazon Ads console.
        ad_groups_data: withPicks(all_data?.ad_group, all_data?.name, selected_product_list, selected_targeting_list),
      },
      true
    );
    set_loading(false);
    if (response?.status) {
      DisplayNotification("success", "Success", (response?.data as any)?.message || "Sponsored TV campaign created successfully");
      setMode?.("campaign-list");
    } else {
      DisplayNotification("error", "Error", response?.message || "Failed to create campaign");
    }
  };

  return (
    <>
      <div
        className="stepper stepper-pills stepper-column d-flex flex-column flex-lg-row align-items-start"
        id="kt_stepper_example_vertical"
      >
        <SDSteps
          selectedStep={selectedStep}
          setSelectedStep={setSelectedStep}
        />
        <div className="flex-row-fluid">
          <div style={{ minHeight: 500 }}>
            <div className="mb-5 ">
              {selectedStep === "step1" && (
                <STVCreateCampaign
                  all_data={all_data}
                  set_all_data={set_all_data}
                />
              )}
              {selectedStep === "step2" && (
                <STVAdgroup all_data={all_data} set_all_data={set_all_data} />
              )}
              {selectedStep === "step3" && (
                <STVProducts
                  // selected_adgroup_list={selected_adgroup_list}
                  product_list={product_list}
                  selected_product_list={selected_product_list}
                  set_selected_product_list={set_selected_product_list}
                  all_common_hide_show={all_common_hide_show}
                  set_all_common_hide_show={set_all_common_hide_show}
                />
              )}
              {selectedStep === "step4" && (
                <TargetingPicker
                  marketplaceId={selected_marketplace}
                  adType="TV"
                  asins={[]}
                  selected={selected_targeting_list}
                  setSelected={set_selected_targeting_list}
                />
              )}
              {selectedStep === "step5" && (
                <TvVideoUpload
                  marketplaceId={selected_marketplace}
                  asins={(selected_product_list ?? []).map((p: any) => p?.asin1).filter(Boolean)}
                  value={(all_data as any)?.video_asset ?? null}
                  onChange={(v) => set_all_data({ ...all_data, video_asset: v } as any)}
                />
              )}
              {selectedStep === "step5" && (
                <STVAddSettings
                  all_data={all_data}
                  set_all_data={set_all_data}
                />
              )}
            </div>
          </div>

          <div className="d-flex flex-stack">
            <div className="me-2">
              {selectedStep !== "step1" && (
                <button
                  type="button"
                  className="btn btn-dark fw-bold fs-7"
                  onClick={() => {
                    const newStep =
                      selectedStep === "step5"
                        ? "step4"
                        : selectedStep === "step4"
                        ? "step3"
                        : selectedStep === "step3"
                        ? "step2"
                        : "step1";
                    setSelectedStep(newStep);
                  }}
                >
                  Back
                </button>
              )}
            </div>

            <div>
              {selectedStep == "step5" && (
                <button
                  type="button"
                  className="btn btn-primary fs-7 fw-bold"
                  disabled={loading}
                  onClick={CreateSTVCampaign}
                >
                  {loading ? (
                    <span className="indicator-progress">
                      Please wait...
                      <span className="spinner-border spinner-border-sm align-middle ms-2" />
                    </span>
                  ) : (
                    <span className="indicator-label">Launch Campaign</span>
                  )}
                </button>
              )}

              {selectedStep !== "step5" && (
                <button
                  type="button"
                  className="btn btn-primary fs-7 fw-bold"
                  onClick={() => {
                    const newStep =
                      selectedStep === "step1"
                        ? "step2"
                        : selectedStep === "step2"
                        ? "step3"
                        : selectedStep === "step3"
                        ? "step4"
                        : selectedStep === "step4"
                        ? "step5"
                        : "step6";
                    setSelectedStep(newStep);
                  }}
                >
                  Continue
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

export default SponsoredTV;
