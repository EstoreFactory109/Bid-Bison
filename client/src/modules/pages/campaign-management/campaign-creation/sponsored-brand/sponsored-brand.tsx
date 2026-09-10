import React, { useEffect, useState } from "react";
import SBAdFormat from "./lib/ad_format";
import SBAdgroup from "./lib/ad_group";
import SBProducts from "./lib/add_products";
import SBCreateAnAdd from "./lib/create_an_add";
import SBCreateCampaign from "./lib/create_campaign";
import SBManualTargeting from "./lib/manual_targeting";
import SBSteps, { getSbSteps } from "./lib/steps";
import { Spin } from "antd";
import dayjs from "dayjs";
import { DefaultPerPage, DisplayNotification, ConvertParams } from "../../../../../config";
import { MakeApiCall } from "../../../../../apis/make-api-call";

const SponsoredBrand = (props) => {
  const { setMode, selected_marketplace } = props;
  const [selectedStep, setSelectedStep] = useState("step1");
  const [product_list, set_product_list] = useState([]);
  const [selected_product_list, set_selected_product_list] = useState([]);
  const [negative_keyword_list, set_negative_keyword_list] = useState([]);
  const [selected_keyword_list, set_selected_keyword_list] = useState([]);
  const [selected_categroy_list, set_selected_categroy_list] = useState([]);
  const [
    selected_individual_product_list,
    set_selected_individual_product_list,
  ] = useState([]);
  const [totalPage, setTotalPage] = useState(1);

  const [all_data, set_all_data] = useState({
    state: "PAUSED",
    campaign_ad_type: "SB",
    name: "",
    start_date: dayjs()?.format("YYYY-MM-DD"),
    end_date: dayjs().add(30, "d")?.format("YYYY-MM-DD"),
    daily_budget: "",
    budget_type: "daily",
    run_indefinitely: false,
    ad_group: [],
    campaign_goal: "drive_page_visits",
    is_automate_bidding: false,
    bid_adjusted_by: "increase_by",
    bid_adjusted_value: "",
    product_store_video: "product",
    landing_page_option: "store_on_amazon",
    landing_page_url: "",
    advertise_name: "",
    advertise_type: "MOBILE",
    // Creative (step 5). These are the fields the ad itself is built from — see
    // create_an_add.tsx — and they are sent to the backend as `creative`.
    brand_entity_id: null,
    brand_name: "",
    headline: "",
    brand_logo_asset_id: "",
    brand_logo_name: "",
    creative_asins: "",
    video_asset_ids: "",
  });

  const [all_common_hide_show, set_all_common_hide_show] = useState({
    add_items: "search",
    target_type: "categories",
    categories_type: "suggested",
    individual_product_type: "suggested",
    negative_targeting: "negative_exact",
    manual_keyword_targeting: "suggested",
    manual_product_targeting: "category",
    manual_product_category: "suggested",
    manual_product_individual: "suggested",
  });

  const [all_filters, set_all_filters] = useState({
    page: 1,
    "per-page": DefaultPerPage,
    search_key: "",
  });

  const [manual_sub_targeting_type, set_manual_sub_targeting_type] =
    useState("keyword_targeting");

  const [loading, set_loading] = useState(false);

  // `selected_marketplace` arrives from the parent asynchronously, so on mount it is still
  // null. ConvertParams drops null values, so firing this with an empty dependency array
  // sent the request with NO marketplace_id, the endpoint answered 400 and the product
  // list stayed empty — with nothing to retrigger it, since it only ever ran once.
  // Whether products appeared came down to whether the marketplace happened to resolve
  // before this component mounted.
  useEffect(() => {
    if (!selected_marketplace) return;
    GetProductList(all_filters);
  }, [selected_marketplace]);

  // Everything the ad (not the campaign) is built from. Kept as one object so the same
  // shape is sent whether it came from the wizard or is later reused elsewhere.
  const buildCreative = () => {
    const asins = [
      ...selected_product_list
        .map((p) => p?.asin ?? p?.asin1 ?? p?.parent_asin)
        .filter(Boolean),
      ...String(all_data?.creative_asins ?? "")
        .split(",")
        .map((a) => a.trim())
        .filter(Boolean),
    ];
    const videoAssetIds = String(all_data?.video_asset_ids ?? "")
      .split(",")
      .map((a) => a.trim())
      .filter(Boolean);

    return {
      ad_format: all_data?.product_store_video,
      ad_name: all_data?.advertise_name,
      brand_name: all_data?.brand_name,
      headline: all_data?.headline,
      brand_logo_asset_id: all_data?.brand_logo_asset_id,
      asins: [...new Set(asins)],
      video_asset_ids: videoAssetIds,
      landing_page: {
        page_type: all_data?.landing_page_option,
        url: all_data?.landing_page_url,
      },
    };
  };

  const CreateSBCampaign = async () => {
    if (!selected_marketplace) {
      DisplayNotification("error", "Error", "No marketplace selected");
      return;
    }

    const isStoreSpotlight = all_data?.product_store_video === "store_spotlight";
    const creative = buildCreative();

    // Each rule names the step that fixes it AND jumps there, so a message like "select a
    // brand on the Create an Ad step" lands the user on that step instead of leaving them
    // to hunt for it.
    const problems: { step: string; message: string }[] = [
      { step: "step1", message: !all_data?.name ? "Campaign name is required" : "" },
      {
        step: "step1",
        message:
          !all_data?.daily_budget || Number(all_data?.daily_budget) <= 0
            ? "Daily budget must be greater than 0"
            : "",
      },
      {
        // The creative is attached to an ad, and an ad belongs to an ad group. With no ad
        // group there is nowhere to put it and the campaign launches unable to serve.
        step: "step2",
        message: !all_data?.ad_group?.length
          ? "Add an ad group on the Add Ad Group step — the ad and its creative live inside it"
          : "",
      },
      {
        // A Store landing page IS its URL — Amazon has nothing to send the shopper to
        // without one.
        step: "step3",
        message:
          (isStoreSpotlight || all_data?.landing_page_option === "store_on_amazon") &&
          !all_data?.landing_page_url?.trim()
            ? "Enter the Store page URL on the Ad Format step, or switch the landing page to a product page"
            : "",
      },
      {
        // Amazon rejects an SB campaign that is not scoped to a Brand Registry brand.
        step: "step5",
        message: !all_data?.brand_entity_id
          ? "Select a brand on the Create an Ad step — Sponsored Brands campaigns require one"
          : "",
      },
      {
        step: "step5",
        message: !all_data?.headline?.trim()
          ? "Enter a headline on the Create an Ad step"
          : "",
      },
      {
        // Amazon rejects the ad outright without one:
        // AD_CREATIVE_BRAND_LOGO_ASSET_ID_EMPTY at $.creative.brandLogoAssetID.
        // Caught here so the campaign and ad group are not created first and left
        // stranded without an ad.
        step: "step5",
        message: !all_data?.brand_logo_asset_id
          ? "Upload a brand logo on the Create an Ad step — Amazon rejects a Sponsored Brands ad without one"
          : "",
      },
      {
        step: isStoreSpotlight ? "step5" : "step4",
        message:
          !isStoreSpotlight && creative.asins.length === 0
            ? "Select at least one product to advertise"
            : "",
      },
    ];

    const problem = problems.find((p) => p.message);
    if (problem) {
      setSelectedStep(problem.step);
      DisplayNotification("error", "Error", problem.message);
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
          campaign_ad_type: "SPONSORED_BRANDS",
          targeting_type: "MANUAL",
          budget: Number(all_data?.daily_budget),
          brand_entity_id: all_data?.brand_entity_id,
          creative,
        },
        ad_groups_data: all_data?.ad_group?.length > 0 ? all_data?.ad_group : [],
      },
      true
    );
    set_loading(false);
    if (response?.status) {
      DisplayNotification("success", "Success", (response?.data as any)?.message || "Sponsored Brands campaign created successfully");
      setMode?.("campaign-list");
    } else {
      DisplayNotification("error", "Error", response?.message || "Failed to create campaign");
    }
  };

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

  // Both the rail and these buttons walk the same list, so a step can never be rendered in
  // one and missing from the other — which is how "Create an Ad" became unreachable.
  const steps = getSbSteps(all_data);
  const stepIndex = Math.max(0, steps.findIndex((s) => s.key === selectedStep));
  const isFirstStep = stepIndex === 0;
  const isLastStep = stepIndex === steps.length - 1;

  return (
    <>
      {/* Launching runs three sequential Amazon calls (campaign, ad group, ad) and can
          take several seconds. The in-button spinner alone left the rest of the page
          looking idle and invited a second click. */}
      <Spin
        spinning={loading}
        fullscreen
        tip="Creating your campaign on Amazon — this can take a few seconds."
      />
      <div
        className="stepper stepper-pills stepper-column d-flex flex-column flex-lg-row align-items-start"
        id="kt_stepper_example_vertical"
      >
        <SBSteps
          selectedStep={selectedStep}
          setSelectedStep={setSelectedStep}
          all_data={all_data}
        />
        <div className="flex-row-fluid">
          <div style={{ minHeight: 500 }}>
            <div className="mb-5 ">
              {selectedStep === "step1" && (
                <SBCreateCampaign
                  all_data={all_data}
                  set_all_data={set_all_data}
                />
              )}
              {selectedStep === "step2" && (
                <SBAdgroup all_data={all_data} set_all_data={set_all_data} />
              )}
              {selectedStep === "step3" && (
                <SBAdFormat all_data={all_data} set_all_data={set_all_data} />
              )}
              {selectedStep === "step4" &&
              all_data?.landing_page_option === "new_landing_page" ? (
                <SBProducts
                  product_list={product_list}
                  selected_product_list={selected_product_list}
                  set_selected_product_list={set_selected_product_list}
                  all_common_hide_show={all_common_hide_show}
                  set_all_common_hide_show={set_all_common_hide_show}
                />
              ) : (
                ""
              )}
              {selectedStep === "step4" &&
              all_data?.landing_page_option !== "new_landing_page" ? (
                <SBManualTargeting
                  all_data={all_data}
                  negative_keyword_list={negative_keyword_list}
                  set_negative_keyword_list={set_negative_keyword_list}
                  all_common_hide_show={all_common_hide_show}
                  set_all_common_hide_show={set_all_common_hide_show}
                  selected_product_list={selected_product_list}
                  manual_sub_targeting_type={manual_sub_targeting_type}
                  set_manual_sub_targeting_type={set_manual_sub_targeting_type}
                  selected_keyword_list={selected_keyword_list}
                  set_selected_keyword_list={set_selected_keyword_list}
                  selected_individual_product_list={
                    selected_individual_product_list
                  }
                  set_selected_individual_product_list={
                    set_selected_individual_product_list
                  }
                  selected_categroy_list={selected_categroy_list}
                  set_selected_categroy_list={set_selected_categroy_list}
                />
              ) : (
                ""
              )}
              {selectedStep === "step5" && (
                <SBCreateAnAdd
                  all_data={all_data}
                  set_all_data={set_all_data}
                  selected_marketplace={selected_marketplace}
                  selected_product_list={selected_product_list}
                />
              )}
            </div>
          </div>

          <div className="d-flex flex-stack">
            <div className="me-2">
              {!isFirstStep && (
                <button
                  type="button"
                  className="btn btn-dark fw-bold fs-7"
                  onClick={() => setSelectedStep(steps[stepIndex - 1].key)}
                >
                  Back
                </button>
              )}
            </div>

            <div>
              {/* Launch only on the final step. It used to render on every step, so the
                  campaign could be submitted before the ad — the brand, headline and
                  products — had been filled in at all. */}
              {isLastStep ? (
                <button
                  type="button"
                  className="btn btn-primary fs-7 fw-bold"
                  disabled={loading}
                  onClick={CreateSBCampaign}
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
              ) : (
                <button
                  type="button"
                  className="btn btn-primary fs-7 fw-bold"
                  onClick={() => setSelectedStep(steps[stepIndex + 1].key)}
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

export default SponsoredBrand;
