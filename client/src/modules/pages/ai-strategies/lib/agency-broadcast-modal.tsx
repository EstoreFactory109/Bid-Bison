import { InputNumber, Modal, Select, Tag, Alert } from "antd";
import React, { useEffect, useState } from "react";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../config";

const CAMPAIGN_TYPE_OPTIONS = [
  { label: "Sponsored Products", value: "SPONSORED_PRODUCTS" },
  { label: "Sponsored Brands",   value: "SPONSORED_BRANDS" },
  { label: "Sponsored Display",  value: "SPONSORED_DISPLAY" },
];

const MARKETPLACE_CURRENCY: Record<string, { symbol: string; code: string; isInteger?: boolean }> = {
  ATVPDKIKX0DC:  { symbol: "$",   code: "USD" },
  A2EUQ1WTGCTBG2:{ symbol: "C$",  code: "CAD" },
  A1AM78C64UM0Y8:{ symbol: "MX$", code: "MXN" },
  A1F83G8C2ARO7P:{ symbol: "£",   code: "GBP" },
  A1PA6795UKMFR9:{ symbol: "€",   code: "EUR" },
  A13V1IB3VIYZZH:{ symbol: "€",   code: "EUR" },
  APJ6JRA9NG5V4: { symbol: "€",   code: "EUR" },
  A1RKKUPIHCS9HS:{ symbol: "€",   code: "EUR" },
  A1VC38T7YXB528:{ symbol: "¥",   code: "JPY", isInteger: true },
  A21TJRUUN4KGV: { symbol: "₹",   code: "INR" },
  A39IBJ37TRP1C6:{ symbol: "A$",  code: "AUD" },
};

interface BroadcastResult {
  clientId: number;
  clientName: string;
  email: string;
  status: "applied" | "failed" | "no_campaigns";
  campaigns?: number;
  error?: string;
}

interface BroadcastSummary {
  applied: number;
  failed: number;
  no_campaigns: number;
  total: number;
  results: BroadcastResult[];
}

const AgencyBroadcastModal = (props) => {
  const {
    show,
    onHide,
    onSuccess,
    preset,
    marketplaceOptions = [],
  } = props;

  const [marketplaceId, setMarketplaceId]   = useState<string | null>(null);
  const [campaignType, setCampaignType]     = useState<string[]>(["SPONSORED_PRODUCTS"]);
  const [targetAcos, setTargetAcos]         = useState<number | null>(null);
  const [breakEven, setBreakEven]           = useState<number | null>(null);
  const [bidFloor, setBidFloor]             = useState<number>(0.2);
  const [bidCeiling, setBidCeiling]         = useState<number>(2.5);
  const [submitting, setSubmitting]         = useState(false);
  const [summary, setSummary]               = useState<BroadcastSummary | null>(null);

  const isAllMarketplaces = marketplaceId === "ALL";
  const currency = isAllMarketplaces
    ? { symbol: "$", code: "USD", isInteger: false }
    : (MARKETPLACE_CURRENCY[marketplaceId ?? ""] ?? { symbol: "$", code: "USD" });

  useEffect(() => {
    if (show && preset) {
      // Default to "All Marketplaces"
      const firstMkt = "ALL";
      const mktCurrency = { symbol: "$", code: "USD", isInteger: false };
      setMarketplaceId(firstMkt);
      setCampaignType(preset?.ad_type ? [preset.ad_type] : ["SPONSORED_PRODUCTS"]);
      setTargetAcos(null);
      setBreakEven(null);
      setBidFloor(mktCurrency.isInteger ? 20 : (preset?.default_bid_floor ?? 0.2));
      setBidCeiling(mktCurrency.isInteger ? 250 : (preset?.default_bid_ceiling ?? 2.5));
      setSummary(null);
    }
  }, [show, preset, marketplaceOptions]);

  const submit = async () => {
    if (!marketplaceId) {
      DisplayNotification("error", "Error", "Please select a marketplace.");
      return;
    }
    if (!campaignType || campaignType.length === 0) {
      DisplayNotification("error", "Error", "Please select at least one campaign type.");
      return;
    }
    if (!targetAcos || Number(targetAcos) <= 0) {
      DisplayNotification("error", "Error", "Target ACoS is required.");
      return;
    }
    if (preset?.needs_break_even && (!breakEven || Number(breakEven) <= 0)) {
      DisplayNotification("error", "Error", "This strategy requires a Break-even ACoS.");
      return;
    }
    if (Number(bidCeiling) <= Number(bidFloor)) {
      DisplayNotification("error", "Error", "Bid ceiling must be greater than bid floor.");
      return;
    }

    setSubmitting(true);
    setSummary(null);

    const selectedMarket = marketplaceOptions.find((m) => m.value === marketplaceId);
    const body = {
      preset_key:       preset?.key,
      marketplace_id:   marketplaceId,
      marketplace_name: selectedMarket?.name ?? marketplaceId,
      campaign_type:    campaignType,
      target_acos:      Number(targetAcos),
      break_even:       preset?.needs_break_even ? Number(breakEven) : undefined,
      bid_floor:        Number(bidFloor),
      bid_ceiling:      Number(bidCeiling),
    };

    const response: any = await MakeApiCall("agency/broadcast/ai-strategy", "post", body, true);
    setSubmitting(false);

    if (response?.status) {
      const data: BroadcastSummary = response?.data?.data ?? response?.data;
      setSummary(data);
      if (data.applied > 0) {
        DisplayNotification(
          "success",
          "Broadcast Complete",
          `Applied to ${data.applied} of ${data.total} client${data.total !== 1 ? "s" : ""}.`
        );
        onSuccess && onSuccess();
      } else {
        DisplayNotification("warning", "No clients updated", "No clients had matching campaigns in this marketplace.");
      }
    } else {
      DisplayNotification("error", "Error", response?.message || "Broadcast failed.");
    }
  };

  const handleClose = () => {
    setSummary(null);
    onHide && onHide();
  };

  return (
    <Modal
      title={preset?.name ? `Apply to All Clients: ${preset?.name}` : "Apply Strategy to All Clients"}
      open={show}
      onCancel={handleClose}
      onOk={summary ? handleClose : submit}
      okText={summary ? "Done" : submitting ? "Applying…" : `Apply to All Clients`}
      confirmLoading={submitting}
      width={580}
      destroyOnClose
    >
      {preset?.description && !summary && (
        <div className="text-muted mb-4">{preset?.description}</div>
      )}

      {!summary ? (
        <>
          <Alert
            type="info"
            showIcon
            className="mb-4"
            message="This will apply the strategy to all campaigns of the selected type across every client account. Campaigns are auto-detected per client."
          />

          <div className="row mb-4">
            <div className="col-md-6">
              <label className="fs-7 fw-bold mb-1 d-block required">Marketplace</label>
              <Select
                className="w-100"
                size="large"
                placeholder="Select marketplace"
                options={[
                  { label: "All Marketplaces (auto-convert bids)", value: "ALL" },
                  ...marketplaceOptions,
                ]}
                value={marketplaceId}
                onChange={(mid) => {
                  const mktCurrency = mid === "ALL"
                    ? { symbol: "$", code: "USD", isInteger: false }
                    : (MARKETPLACE_CURRENCY[mid ?? ""] ?? { symbol: "$", code: "USD", isInteger: false });
                  setMarketplaceId(mid);
                  setBidFloor(mktCurrency.isInteger ? 20 : (preset?.default_bid_floor ?? 0.2));
                  setBidCeiling(mktCurrency.isInteger ? 250 : (preset?.default_bid_ceiling ?? 2.5));
                }}
              />
            </div>
            <div className="col-md-6">
              <label className="fs-7 fw-bold mb-1 d-block required">Campaign Type</label>
              <Select
                className="w-100"
                size="large"
                mode="multiple"
                maxTagCount="responsive"
                options={CAMPAIGN_TYPE_OPTIONS}
                value={campaignType}
                onChange={setCampaignType}
              />
            </div>
          </div>

          <div className="row">
            <div className="col-md-6 mb-4">
              <label className="fs-7 fw-bold mb-1 d-block required">Target ACoS (%)</label>
              <InputNumber
                className="w-100"
                size="large"
                min={0} max={100} step={1}
                placeholder="e.g. 25"
                value={targetAcos}
                onChange={(v) => setTargetAcos(v)}
              />
            </div>
            {preset?.needs_break_even && (
              <div className="col-md-6 mb-4">
                <label className="fs-7 fw-bold mb-1 d-block required">Break-even ACoS (%)</label>
                <InputNumber
                  className="w-100"
                  size="large"
                  min={0} max={100} step={1}
                  placeholder="e.g. 40"
                  value={breakEven}
                  onChange={(v) => setBreakEven(v)}
                />
              </div>
            )}
          </div>

          {isAllMarketplaces && (
            <Alert
              type="warning"
              showIcon
              className="mb-4"
              message="Bids are entered in USD and will be automatically converted to each client's local currency (GBP, EUR, JPY, etc.) when applied."
            />
          )}

          <div className="row">
            <div className="col-md-6 mb-4">
              <label className="fs-7 fw-bold mb-1 d-block">
                Bid Floor <span className="text-muted">({currency.code}{isAllMarketplaces ? " · auto-converted" : ""})</span>
              </label>
              <InputNumber
                className="w-100"
                size="large"
                addonBefore={currency.symbol}
                min={currency.isInteger ? 1 : 0.02}
                step={currency.isInteger ? 1 : 0.05}
                precision={currency.isInteger ? 0 : 2}
                value={bidFloor}
                onChange={(v) => setBidFloor(v ?? (currency.isInteger ? 20 : 0.2))}
              />
            </div>
            <div className="col-md-6 mb-4">
              <label className="fs-7 fw-bold mb-1 d-block">
                Bid Ceiling <span className="text-muted">({currency.code}{isAllMarketplaces ? " · auto-converted" : ""})</span>
              </label>
              <InputNumber
                className="w-100"
                size="large"
                addonBefore={currency.symbol}
                min={currency.isInteger ? 2 : 0.05}
                step={currency.isInteger ? 5 : 0.05}
                precision={currency.isInteger ? 0 : 2}
                value={bidCeiling}
                onChange={(v) => setBidCeiling(v ?? (currency.isInteger ? 250 : 2.5))}
              />
            </div>
          </div>
        </>
      ) : (
        <div>
          <div className="d-flex gap-3 mb-4 flex-wrap">
            <div className="border rounded p-3 text-center" style={{ minWidth: 100 }}>
              <div className="fs-2 fw-bold text-success">{summary.applied}</div>
              <div className="text-muted fs-7">Applied</div>
            </div>
            <div className="border rounded p-3 text-center" style={{ minWidth: 100 }}>
              <div className="fs-2 fw-bold text-warning">{summary.no_campaigns}</div>
              <div className="text-muted fs-7">No campaigns</div>
            </div>
            {summary.failed > 0 && (
              <div className="border rounded p-3 text-center" style={{ minWidth: 100 }}>
                <div className="fs-2 fw-bold text-danger">{summary.failed}</div>
                <div className="text-muted fs-7">Failed</div>
              </div>
            )}
            <div className="border rounded p-3 text-center" style={{ minWidth: 100 }}>
              <div className="fs-2 fw-bold">{summary.total}</div>
              <div className="text-muted fs-7">Total clients</div>
            </div>
          </div>

          <div style={{ maxHeight: 260, overflowY: "auto" }}>
            {summary.results.map((r) => (
              <div
                key={r.clientId}
                className="d-flex align-items-center justify-content-between py-2 border-bottom"
              >
                <div>
                  <div className="fw-semibold fs-7">{r.clientName}</div>
                  <div className="text-muted fs-8">{r.email}</div>
                </div>
                <div className="d-flex align-items-center gap-2">
                  {r.status === "applied" && (
                    <>
                      <span className="text-muted fs-8">{r.campaigns} campaigns</span>
                      <Tag color="success">Applied</Tag>
                    </>
                  )}
                  {r.status === "no_campaigns" && <Tag color="default">No campaigns</Tag>}
                  {r.status === "failed" && (
                    <Tag color="error" title={r.error}>Failed</Tag>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
};

export default AgencyBroadcastModal;
