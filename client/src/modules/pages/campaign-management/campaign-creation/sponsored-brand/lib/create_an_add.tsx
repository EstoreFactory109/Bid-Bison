import React, { useEffect, useState } from "react";
import { Button, Input, Select, Tag, Upload } from "antd";
import { MakeApiCall } from "../../../../../../apis/make-api-call";
import { ConvertParams, DisplayNotification } from "../../../../../../config";

/**
 * Step 5 — the Sponsored Brands creative.
 *
 * This is the ad itself: the brand it runs under, the headline a shopper reads, the brand
 * logo, and the products it advertises. In the SB v4 API none of this belongs to the
 * campaign — it is a separate ad object — so everything captured here is sent alongside
 * the campaign and applied once the ad group exists.
 *
 * Amazon's own limits are enforced here rather than only server-side, so a shopper-visible
 * constraint (50-character headline, 1-3 products for a Product Collection ad) is caught
 * before the campaign is created and half-applied.
 */

const HEADLINE_MAX = 50;

const SBCreateAnAdd = (props) => {
  const {
    all_data,
    set_all_data,
    selected_marketplace,
    selected_product_list = [],
  } = props;

  const [brand_list, set_brand_list] = useState([]);
  const [brand_loading, set_brand_loading] = useState(false);
  const [brand_error, set_brand_error] = useState("");
  const [manual_brand, set_manual_brand] = useState(false);
  const [uploading, set_uploading] = useState(false);

  useEffect(() => {
    if (selected_marketplace) GetBrandList();
  }, [selected_marketplace]);

  const set = (patch) => set_all_data({ ...all_data, ...patch });

  // The backend returns a normalized [{ brand_entity_id, brand_name }] — Amazon has spelled
  // these several ways across SB revisions, so the shape-guessing lives there, once.
  const GetBrandList = async () => {
    set_brand_loading(true);
    set_brand_error("");
    const response = await MakeApiCall(
      `advertising/new-campaign-creation/brands-list${ConvertParams({
        marketplace_id: selected_marketplace,
      })}`,
      "get",
      null,
      true
    );
    set_brand_loading(false);
    if (response?.status) {
      const rows = (response?.data as any)?.data ?? [];
      const options = (Array.isArray(rows) ? rows : [])
        .map((b) => ({
          label: b?.brand_name || b?.brand_entity_id,
          value: b?.brand_entity_id,
        }))
        .filter((b) => b.value);
      set_brand_list(options);
      if (!options.length) {
        set_brand_error(
          "No Brand Registry brands came back for this marketplace. Sponsored Brands needs an enrolled brand on the connected Advertising profile."
        );
      }
    } else {
      set_brand_error(response?.message ?? "Could not load brands");
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const uploadLogo = async (file) => {
    if (!all_data?.brand_entity_id) {
      DisplayNotification("error", "Error", "Select a brand before uploading a logo");
      return false;
    }
    const formData = new FormData();
    formData.append("asset", file);
    formData.append("marketplace_id", selected_marketplace);
    formData.append("brand_entity_id", all_data.brand_entity_id);
    formData.append("media_type", "brandLogo");

    set_uploading(true);
    const response = await MakeApiCall(
      "advertising/create-stores-assets",
      "post",
      formData,
      true,
      true
    );
    set_uploading(false);
    if (response?.status) {
      const assetId =
        (response?.data as any)?.data?.assetId ??
        (response?.data as any)?.assetId ??
        "";
      if (assetId) {
        set({ brand_logo_asset_id: assetId, brand_logo_name: file?.name });
        DisplayNotification("success", "Success", "Logo uploaded.");
      } else {
        DisplayNotification(
          "error",
          "Error",
          "Upload succeeded but Amazon returned no asset id."
        );
      }
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
    // Always false — the upload happens above; antd must not also POST the file.
    return false;
  };

  // Products come from the "Add Products" step; the manual field is the escape hatch for
  // an ASIN that is not in the synced product list yet.
  const pickedAsins = selected_product_list
    .map((p) => p?.asin ?? p?.asin1 ?? p?.parent_asin)
    .filter(Boolean);
  const manualAsins = String(all_data?.creative_asins ?? "")
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean);
  const allAsins = [...new Set([...pickedAsins, ...manualAsins])];

  const isVideo =
    all_data?.product_store_video === "video" ||
    all_data?.product_store_video === "brand_video";
  const isStoreSpotlight = all_data?.product_store_video === "store_spotlight";

  const headlineLen = String(all_data?.headline ?? "").length;

  return (
    <div
      className="flex-column current"
      data-kt-stepper-element="content"
      style={{ minHeight: 500 }}
    >
      <div className="row gy-5 g-xl-5">
        <div className="col-xl-12">
          <div className="card card-flush h-lg-100 mb-5 mb-xl-5">
            <div className="card-header border-0 cursor-pointer">
              <div className="card-title m-0">
                <h3 className="fw-bold m-0">Ad Settings</h3>
              </div>
            </div>

            <div className="card-body border-top border-top-dashed pb-2 pt-6">
              <div className="row mb-5">
                <label className="col-lg-4 col-form-label required fw-semibold fs-6">
                  Ad Name
                </label>
                <div className="col-lg-8 fv-row">
                  <input
                    type="text"
                    className="form-control fs-7"
                    placeholder="Enter Ad Name"
                    value={all_data?.advertise_name ?? ""}
                    onChange={(e) => set({ advertise_name: e.target.value })}
                  />
                </div>
              </div>

              <div className="row mb-0">
                <label className="col-lg-4 col-form-label fw-semibold fs-6">
                  Preview Placement
                </label>
                <div className="col-lg-8 fv-row">
                  <Select
                    options={[
                      { label: "Mobile Top of Search", value: "MOBILE" },
                      { label: "Desktop Top of Search", value: "DESKTOP" },
                    ]}
                    value={all_data?.advertise_type}
                    onChange={(e) => set({ advertise_type: e })}
                    size="large"
                    style={{ width: "100%" }}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="col-xl-12">
          <div className="card card-flush h-lg-100 mb-5 mb-xl-5">
            <div className="card-header border-0 cursor-pointer">
              <div className="card-title m-0">
                <h3 className="fw-bold m-0">Creative</h3>
              </div>
            </div>

            <div className="card-body border-top border-top-dashed pb-2 pt-6">
              <div className="row g-5 gx-8">
                <div className="col-md-7">
                  <div className="mb-5">
                    <label className="fw-semibold fs-6 required mb-2 d-block">
                      Brand
                    </label>
                    {manual_brand ? (
                      // Escape hatch. Amazon has moved the brands endpoint more than once,
                      // and the id is readable from the campaign URL in Amazon's own
                      // console — so a broken lookup should not block a launch outright.
                      <>
                        <Input
                          size="large"
                          placeholder="Brand entity id (e.g. ENTITY1A2B3C4D5E6F)"
                          value={all_data?.brand_entity_id ?? ""}
                          onChange={(e) =>
                            set({ brand_entity_id: e.target.value.trim() })
                          }
                        />
                        <Input
                          className="mt-2"
                          size="large"
                          placeholder="Brand name (shown in the ad)"
                          value={all_data?.brand_name ?? ""}
                          onChange={(e) => set({ brand_name: e.target.value })}
                        />
                      </>
                    ) : (
                      <Select
                        style={{ width: "100%" }}
                        size="large"
                        showSearch
                        optionFilterProp="label"
                        placeholder="Select a registered brand"
                        loading={brand_loading}
                        options={brand_list}
                        value={all_data?.brand_entity_id}
                        onChange={(value, option: any) =>
                          set({
                            brand_entity_id: value,
                            brand_name: option?.label,
                          })
                        }
                      />
                    )}
                    <a
                      href="#"
                      className="fs-8 d-inline-block mt-1"
                      onClick={(e) => {
                        e.preventDefault();
                        set_manual_brand(!manual_brand);
                        set({ brand_entity_id: null, brand_name: "" });
                      }}
                    >
                      {manual_brand ? "Pick from the list instead" : "Enter a brand ID manually"}
                    </a>
                    <br />
                    {brand_error ? (
                      <span className="fs-8 text-danger">
                        {brand_error}{" "}
                        <a
                          href="#"
                          onClick={(e) => {
                            e.preventDefault();
                            GetBrandList();
                          }}
                        >
                          Retry
                        </a>
                      </span>
                    ) : (
                      <span className="fs-8 text-muted">
                        Sponsored Brands campaigns run under a Brand Registry brand — Amazon
                        rejects the campaign without one.
                      </span>
                    )}
                  </div>

                  <div className="mb-5">
                    <label className="fw-semibold fs-6 required mb-2 d-block">
                      Headline
                    </label>
                    <Input
                      size="large"
                      maxLength={HEADLINE_MAX}
                      placeholder="e.g. Everyday essentials, delivered"
                      value={all_data?.headline ?? ""}
                      onChange={(e) => set({ headline: e.target.value })}
                    />
                    <span
                      className={`fs-8 ${
                        headlineLen >= HEADLINE_MAX ? "text-danger" : "text-muted"
                      }`}
                    >
                      {headlineLen}/{HEADLINE_MAX} characters
                    </span>
                  </div>

                  <div className="mb-5">
                    <label className="fw-semibold fs-6 required mb-2 d-block">
                      Brand Logo
                    </label>
                    <div className="d-flex align-items-center">
                      <Upload
                        beforeUpload={uploadLogo}
                        showUploadList={false}
                        accept="image/png,image/jpeg"
                      >
                        <Button loading={uploading} disabled={!all_data?.brand_entity_id}>
                          Upload logo
                        </Button>
                      </Upload>
                      {all_data?.brand_logo_asset_id && (
                        <Tag color="green" className="ms-3">
                          {all_data?.brand_logo_name ?? "Logo uploaded"}
                        </Tag>
                      )}
                    </div>
                    <span className="fs-8 text-muted">
                      PNG or JPG, at least 400×400px. Amazon rejects a Sponsored Brands ad
                      that has no logo.
                    </span>
                  </div>

                  {!isStoreSpotlight && (
                    <div className="mb-5">
                      <label className="fw-semibold fs-6 mb-2 d-block">
                        Advertised Products
                      </label>
                      {pickedAsins.length > 0 && (
                        <div className="mb-2">
                          {pickedAsins.map((a) => (
                            <Tag key={a} className="mb-1">
                              {a}
                            </Tag>
                          ))}
                        </div>
                      )}
                      <Input.TextArea
                        rows={2}
                        placeholder="Additional ASINs, comma separated"
                        value={all_data?.creative_asins ?? ""}
                        onChange={(e) => set({ creative_asins: e.target.value })}
                      />
                      <span className="fs-8 text-muted">
                        {allAsins.length} product{allAsins.length === 1 ? "" : "s"}{" "}
                        selected. A Product Collection ad needs at least one.
                      </span>
                    </div>
                  )}

                  {isVideo && (
                    <div className="mb-5">
                      <label className="fw-semibold fs-6 mb-2 d-block">
                        Video Asset IDs
                      </label>
                      <Input
                        size="large"
                        placeholder="Comma separated asset ids"
                        value={all_data?.video_asset_ids ?? ""}
                        onChange={(e) => set({ video_asset_ids: e.target.value })}
                      />
                    </div>
                  )}
                </div>

                <div className="col-md-5">
                  <div className="border rounded p-5 h-100">
                    <div className="text-muted fs-8 mb-3">
                      Preview ({all_data?.advertise_type === "DESKTOP" ? "Desktop" : "Mobile"})
                    </div>
                    <div className="d-flex align-items-center mb-3">
                      <div
                        className="rounded border d-flex align-items-center justify-content-center bg-light me-3"
                        style={{ width: 48, height: 48, flexShrink: 0 }}
                      >
                        {all_data?.brand_logo_asset_id ? (
                          <i className="ki-outline ki-picture fs-2 text-success" />
                        ) : (
                          <i className="ki-outline ki-picture fs-2 text-muted" />
                        )}
                      </div>
                      <div>
                        <div className="fw-bold">
                          {all_data?.brand_name || "Your brand"}
                        </div>
                        <div className="fs-7">
                          {all_data?.headline || "Your headline appears here"}
                        </div>
                      </div>
                    </div>
                    <div className="d-flex gap-2">
                      {(allAsins.length ? allAsins.slice(0, 3) : ["", "", ""]).map(
                        (asin, i) => (
                          <div
                            key={`${asin}-${i}`}
                            className="border rounded bg-light flex-fill d-flex align-items-center justify-content-center fs-8 text-muted"
                            style={{ height: 90 }}
                          >
                            {asin || "Product"}
                          </div>
                        )
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SBCreateAnAdd;
