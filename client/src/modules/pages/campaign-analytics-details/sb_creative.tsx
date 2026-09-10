import React, { useEffect, useState } from "react";
import { Button, Empty, Input, Modal, Select, Spin, Table, Tag, Upload } from "antd";
import { MakeApiCall } from "../../../apis/make-api-call";
import {
  ConvertParams,
  DisplayNotification,
  GetMarketplaceDropdown,
  getPreferredMarketplaceId,
} from "../../../config";

/**
 * Sponsored Brands creative — the ad design (format, headline, brand logo, advertised
 * products and landing page) for one SB campaign.
 *
 * These live on the SB *ad*, not on the campaign, which is why none of it appears in the
 * campaign list: the campaign row only ever carried name/budget/state/dates. The backend
 * reads `sb_campaigns_list` (populated by the daily campaign sync) and falls back to a
 * live Amazon read when a campaign has not been synced yet, so a campaign created a
 * minute ago still renders here.
 */

const AD_FORMAT_LABELS = {
  PRODUCT_COLLECTION: "Product Collection",
  STORE_SPOTLIGHT: "Store Spotlight",
  VIDEO: "Video",
  BRAND_VIDEO: "Brand Video",
};

const LANDING_PAGE_LABELS = {
  STORE: "Store on Amazon",
  DETAIL_PAGE: "Product detail page",
  CUSTOM_URL: "Custom URL",
};

const SbCreative = (props) => {
  const { selctedCampaignData } = props;
  const campaignId = selctedCampaignData?.campaign_id;

  const [loading, setLoading] = useState(true);
  const [marketplaceId, setMarketplaceId] = useState(null);
  const [creative, setCreative] = useState(null);

  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  // The campaign row carries its own marketplace; fall back to the account's preferred one
  // for legacy rows synced before marketplace_id was populated.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (selctedCampaignData?.marketplace_id) {
        if (!cancelled) setMarketplaceId(selctedCampaignData.marketplace_id);
        return;
      }
      const res = await GetMarketplaceDropdown();
      if (!cancelled) {
        setMarketplaceId(getPreferredMarketplaceId(res?.marketplace_list ?? []));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selctedCampaignData?.marketplace_id]);

  useEffect(() => {
    if (marketplaceId && campaignId) GetCreative();
  }, [marketplaceId, campaignId]);

  const GetCreative = async () => {
    setLoading(true);
    const response = await MakeApiCall(
      `advertising/sb-creative${ConvertParams({
        campaign_id: campaignId,
        marketplace_id: marketplaceId,
      })}`,
      "get",
      null,
      true
    );
    setLoading(false);
    if (response?.status) {
      setCreative((response?.data as any)?.data ?? null);
    } else {
      setCreative(null);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const openEdit = (ad) => {
    setEditing({
      ad_id: ad?.ad_id,
      ad_name: ad?.ad_name ?? "",
      headline: ad?.headline ?? "",
      brand_name: ad?.brand_name ?? "",
      brand_logo_asset_id: ad?.brand_logo_asset_id ?? "",
      brand_logo_url: ad?.brand_logo_url ?? "",
      asins: (ad?.asins ?? []).join(", "),
      landing_page_type: ad?.landing_page?.page_type ?? "",
      landing_page_url: ad?.landing_page?.url ?? "",
    });
  };

  const setField = (key, value) =>
    setEditing((prev) => ({ ...prev, [key]: value }));

  const uploadLogo = async (file) => {
    if (!creative?.brand_entity_id) {
      DisplayNotification(
        "error",
        "Error",
        "This campaign has no brand on record yet — run a campaign sync before replacing the logo."
      );
      return false;
    }
    const formData = new FormData();
    formData.append("asset", file);
    formData.append("marketplace_id", marketplaceId);
    formData.append("brand_entity_id", creative.brand_entity_id);
    formData.append("media_type", "brandLogo");

    setUploading(true);
    const response = await MakeApiCall(
      "advertising/create-stores-assets",
      "post",
      formData,
      true,
      true
    );
    setUploading(false);
    if (response?.status) {
      const assetId =
        (response?.data as any)?.data?.assetId ??
        (response?.data as any)?.assetId ??
        "";
      if (assetId) {
        setField("brand_logo_asset_id", assetId);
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
    // Always false: the upload is handled here, antd must not also POST the file.
    return false;
  };

  const saveEdit = async () => {
    if (!editing?.headline?.trim()) {
      DisplayNotification("error", "Error", "Headline is required");
      return;
    }
    setSaving(true);
    const payload: any = {
      marketplace_id: marketplaceId,
      campaign_id: campaignId,
      ad_id: editing.ad_id,
      ad_name: editing.ad_name,
      headline: editing.headline,
      brand_name: editing.brand_name,
    };
    if (editing.brand_logo_asset_id) {
      payload.brand_logo_asset_id = editing.brand_logo_asset_id;
    }
    const asins = String(editing.asins ?? "")
      .split(",")
      .map((a) => a.trim())
      .filter(Boolean);
    if (asins.length) payload.asins = asins;
    if (editing.landing_page_type || editing.landing_page_url) {
      payload.landing_page = {
        ...(editing.landing_page_type && {
          page_type: editing.landing_page_type,
        }),
        ...(editing.landing_page_url && { url: editing.landing_page_url }),
      };
    }

    const response = await MakeApiCall(
      "advertising/sb-creative",
      "put",
      payload,
      true
    );
    setSaving(false);
    if (response?.status) {
      DisplayNotification("success", "Success", "Creative updated.");
      setEditing(null);
      GetCreative();
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const columns = [
    {
      title: "Ad Name",
      dataIndex: "ad_name",
      key: "ad_name",
      render: (text) => (
        <span className="fw-bold text-gray-800">{text || "-"}</span>
      ),
    },
    {
      title: "Format",
      dataIndex: "ad_format",
      key: "ad_format",
      render: (text) =>
        text ? <Tag color="geekblue">{AD_FORMAT_LABELS[text] ?? text}</Tag> : "-",
    },
    {
      title: "Headline",
      dataIndex: "headline",
      key: "headline",
      render: (text) => text || <span className="text-muted">Not set</span>,
    },
    {
      title: "Brand",
      dataIndex: "brand_name",
      key: "brand_name",
      render: (text) => text || "-",
    },
    {
      title: "Logo",
      dataIndex: "brand_logo_url",
      key: "brand_logo_url",
      render: (url, record) =>
        url ? (
          <img
            src={url}
            alt={record?.brand_name ?? "Brand logo"}
            className="rounded border"
            style={{ width: 48, height: 48, objectFit: "contain" }}
          />
        ) : record?.brand_logo_asset_id ? (
          <Tag>Asset set</Tag>
        ) : (
          <span className="text-muted">None</span>
        ),
    },
    {
      title: "Products",
      dataIndex: "asins",
      key: "asins",
      render: (asins) =>
        asins?.length ? (
          <span title={asins.join(", ")}>
            {asins.slice(0, 3).join(", ")}
            {asins.length > 3 ? ` +${asins.length - 3}` : ""}
          </span>
        ) : (
          <span className="text-muted">-</span>
        ),
    },
    {
      title: "Landing Page",
      dataIndex: "landing_page",
      key: "landing_page",
      render: (lp) => {
        if (!lp) return <span className="text-muted">-</span>;
        const label = LANDING_PAGE_LABELS[lp.page_type] ?? lp.page_type ?? "-";
        return (
          <div>
            <div>{label}</div>
            {lp.url && (
              <a
                href={lp.url}
                target="_blank"
                rel="noreferrer"
                className="fs-8 text-muted"
              >
                {lp.url}
              </a>
            )}
          </div>
        );
      },
    },
    {
      title: "State",
      dataIndex: "state",
      key: "state",
      render: (text) =>
        text ? (
          <Tag color={text === "ENABLED" ? "green" : "orange"}>{text}</Tag>
        ) : (
          "-"
        ),
    },
    {
      title: "Action",
      key: "action",
      render: (_, record) => (
        <Button
          size="small"
          type="link"
          disabled={!record?.ad_id}
          onClick={() => openEdit(record)}
        >
          Edit
        </Button>
      ),
    },
  ];

  const ads = creative?.ads ?? [];

  return (
    <div className="container-fluid" id="kt_content_container">
      <div className="row gy-5 g-xl-5 px-0 mx-0">
        <div className="col-12 px-0">
          <div className="card">
            <div className="card-header border-0 pt-6 d-flex align-items-center justify-content-between">
              <div>
                <h3 className="fw-bold m-0">Creative</h3>
                <span className="text-muted fs-7">
                  Ad design for {selctedCampaignData?.campaign_name ?? "this campaign"}
                  {creative?.source === "amazon" && " — fetched live from Amazon"}
                </span>
              </div>
              <Button onClick={GetCreative} disabled={loading}>
                Refresh
              </Button>
            </div>
            <div className="card-body pt-4">
              {loading ? (
                <div className="text-center py-10">
                  <Spin />
                </div>
              ) : ads.length ? (
                <Table
                  rowKey={(r: any) => r?.ad_id ?? r?.ad_name}
                  dataSource={ads}
                  columns={columns}
                  pagination={false}
                  scroll={{ x: "max-content" }}
                />
              ) : (
                <Empty
                  description={
                    <span>
                      No creative found for this campaign.
                      <br />
                      <span className="fs-8 text-muted">
                        Sponsored Brands creative is read from Amazon's ad API — if this
                        campaign was just created, run a campaign sync and check back.
                      </span>
                    </span>
                  }
                />
              )}
            </div>
          </div>
        </div>
      </div>

      <Modal
        open={!!editing}
        title="Edit Creative"
        onCancel={() => setEditing(null)}
        onOk={saveEdit}
        okText="Save & push to Amazon"
        confirmLoading={saving}
        destroyOnClose
      >
        <div className="mb-4">
          <label className="fw-semibold fs-7 mb-1 d-block">Ad Name</label>
          <Input
            value={editing?.ad_name}
            onChange={(e) => setField("ad_name", e.target.value)}
          />
        </div>
        <div className="mb-4">
          <label className="fw-semibold fs-7 mb-1 d-block required">Headline</label>
          <Input
            maxLength={50}
            showCount
            value={editing?.headline}
            onChange={(e) => setField("headline", e.target.value)}
          />
        </div>
        <div className="mb-4">
          <label className="fw-semibold fs-7 mb-1 d-block">Brand Name</label>
          <Input
            value={editing?.brand_name}
            onChange={(e) => setField("brand_name", e.target.value)}
          />
        </div>
        <div className="mb-4">
          <label className="fw-semibold fs-7 mb-1 d-block">Brand Logo</label>
          <div className="d-flex align-items-center gap-3">
            {editing?.brand_logo_url && (
              <img
                src={editing.brand_logo_url}
                alt="Brand logo"
                className="rounded border"
                style={{ width: 48, height: 48, objectFit: "contain" }}
              />
            )}
            <Upload beforeUpload={uploadLogo} showUploadList={false} accept="image/*">
              <Button loading={uploading}>Replace logo</Button>
            </Upload>
          </div>
          {editing?.brand_logo_asset_id && (
            <span className="fs-8 text-muted">
              Asset id: {editing.brand_logo_asset_id}
            </span>
          )}
        </div>
        <div className="mb-4">
          <label className="fw-semibold fs-7 mb-1 d-block">
            Products (ASINs, comma separated)
          </label>
          <Input.TextArea
            rows={2}
            value={editing?.asins}
            onChange={(e) => setField("asins", e.target.value)}
          />
        </div>
        <div className="mb-4">
          <label className="fw-semibold fs-7 mb-1 d-block">Landing Page</label>
          <Select
            style={{ width: "100%" }}
            placeholder="Select landing page type"
            allowClear
            value={editing?.landing_page_type || undefined}
            onChange={(v) => setField("landing_page_type", v ?? "")}
            options={Object.entries(LANDING_PAGE_LABELS).map(([value, label]) => ({
              value,
              label,
            }))}
          />
          {(editing?.landing_page_type === "STORE" ||
            editing?.landing_page_type === "CUSTOM_URL") && (
            <Input
              className="mt-2"
              placeholder="https://..."
              value={editing?.landing_page_url}
              onChange={(e) => setField("landing_page_url", e.target.value)}
            />
          )}
        </div>
      </Modal>
    </div>
  );
};

export default SbCreative;
