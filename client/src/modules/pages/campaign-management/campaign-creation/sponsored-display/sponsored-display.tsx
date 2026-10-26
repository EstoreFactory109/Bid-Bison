import React, { useState, useEffect } from "react";
import SDSteps from "./lib/steps";
import SDCreateCampaign from "./lib/create_campaign";
import SDAdgroup from "./lib/ad_group";
import SDAdFormat from "./lib/ad_format";
import SDProducts from "./lib/add_products";
import { DefaultPerPage } from "../../../../../config";
import { MakeApiCall } from "../../../../../apis/make-api-call";
import { DisplayNotification, ConvertParams } from "../../../../../config";

import dayjs from "dayjs";
import { withPicks } from "../with-picks";
import { Segmented } from "antd";
import TargetingPicker from "../targeting-picker";

const SponsoredDisplay = (props) => {
  const { setMode, selected_marketplace } = props;
  const [selectedStep, setSelectedStep] = useState("step1");
  const [product_list, set_product_list] = useState([]);
  const [selected_product_list, set_selected_product_list] = useState([]);
  const [selected_targeting_list, set_selected_targeting_list] = useState([]);
  const [totalPage, setTotalPage] = useState(1);

  const [all_data, set_all_data] = useState({
    campaign_ad_type: "SD",
    state: "PAUSED",
    name: "",
    start_date: dayjs()?.format("YYYY-MM-DD"),
    end_date: dayjs().add(30, "d")?.format("YYYY-MM-DD"),
    daily_budget: "",
    daily_limit: "",
    run_indefinitely: false,

    ad_group: [],
    keep_sucess_metrics: false,
    cost_per_click: 3,
    optimization_strategy: "REACH",

    format_image_video: "image",
    landing_page_option: "Advertis Products",
    choose_store: "YOUR_STORE",
    choose_page: "HOME",
  });
  const [optimization_strategy_label, set_optimization_strategy_label] =
    useState({
      header: "Reach",
      content:
        "We'll optimize your bids for higher viewable impressions. Drive brand or product awareness by showing your ad to relevant audiences to maximize reach.",
      description:
        "Cost type: Cost per 1,000 viewable impressions (VCPM) | Conversion attributed to viewable impressions and clicks",
    });

  const [all_common_hide_show, set_all_common_hide_show] = useState({
    add_items: "search",
    target_type: "categories",
    categories_type: "suggested",
    individual_product_type: "suggested",
  });
  const [all_filters, set_all_filters] = useState({
    page: 1,
    "per-page": DefaultPerPage,
    search_key: "",
  });

  useEffect(() => {
    GetProductList(all_filters);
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


  const updateOptimizationStrategy = (key, value) => {
    const common_data = {
      ...all_data,
      [key]: value,
    };
    set_all_data(common_data);
  };

  const [loading, set_loading] = useState(false);

  const CreateSDCampaign = async () => {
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
          campaign_ad_type: "SPONSORED_DISPLAY",
          targeting_type: "MANUAL",
          // T00020 = contextual (products, categories), T00030 = audiences; chosen in step 5.
          tactic: (all_data as any)?.tactic === "T00030" ? "T00030" : "T00020",
          budget: Number(all_data?.daily_budget),
        },
        // The products and targets picked in steps 4 and 5 go with the ad group; they used
        // to stay on the page, so the campaign was created with nothing to advertise.
        ad_groups_data: withPicks(all_data?.ad_group, all_data?.name, selected_product_list, selected_targeting_list),
      },
      true
    );
    set_loading(false);
    if (response?.status) {
      DisplayNotification("success", "Success", (response?.data as any)?.message || "Sponsored Display campaign created successfully");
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
                <SDCreateCampaign
                  all_data={all_data}
                  set_all_data={set_all_data}
                />
              )}
              {selectedStep === "step2" && (
                <SDAdgroup
                  all_data={all_data}
                  set_all_data={set_all_data}
                  optimization_strategy_label={optimization_strategy_label}
                  set_optimization_strategy_label={
                    set_optimization_strategy_label
                  }
                  updateOptimizationStrategy={updateOptimizationStrategy}
                />
              )}
              {selectedStep === "step3" && (
                <SDAdFormat
                  all_data={all_data}
                  set_all_data={set_all_data}
                  optimization_strategy_label={optimization_strategy_label}
                  set_optimization_strategy_label={
                    set_optimization_strategy_label
                  }
                  updateOptimizationStrategy={updateOptimizationStrategy}
                />
              )}
              {selectedStep === "step4" && (
                <SDProducts
                  // selected_adgroup_list={selected_adgroup_list}
                  product_list={product_list}
                  selected_product_list={selected_product_list}
                  set_selected_product_list={set_selected_product_list}
                  all_common_hide_show={all_common_hide_show}
                  set_all_common_hide_show={set_all_common_hide_show}
                />
              )}
              {selectedStep === "step5" && (
                <div className="d-flex align-items-center gap-3 mb-4">
                  <span className="fw-bold fs-6">Who should see the ads?</span>
                  <Segmented
                    value={(all_data as any)?.tactic === "T00030" ? "T00030" : "T00020"}
                    onChange={(v) => {
                      // The two kinds are separate campaigns on Amazon, so picks do not carry over.
                      set_all_data({ ...all_data, tactic: v } as any);
                      set_selected_targeting_list([]);
                    }}
                    options={[
                      { value: "T00020", label: "Shoppers on related product pages" },
                      { value: "T00030", label: "Audiences (viewed, bought, interests)" },
                    ]}
                  />
                </div>
              )}
              {selectedStep === "step5" && (
                <TargetingPicker
                  marketplaceId={selected_marketplace}
                  tactic={(all_data as any)?.tactic === "T00030" ? "T00030" : "T00020"}
                  adType="SD"
                  asins={(selected_product_list ?? []).map((p: any) => p?.asin1).filter(Boolean)}
                  selected={selected_targeting_list}
                  setSelected={set_selected_targeting_list}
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
                  onClick={CreateSDCampaign}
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

export default SponsoredDisplay;
