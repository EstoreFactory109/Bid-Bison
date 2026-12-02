import { Divider, Modal, Tag } from "antd";
import React from "react";
import { formatMoneyCents } from "../../../../utils/format";

const BID_ACTION_LABELS: Record<string, string> = {
  increase_by_percent: "Increase by %",
  decrease_by_percent: "Decrease by %",
  increase_by_amount:  "Increase by amount",
  decrease_by_amount:  "Decrease by amount",
  set_to_value:        "Set to value",
  set_to_min_bid:      "Set to min bid",
};

const AD_TYPE_LABELS: Record<string, string> = {
  SPONSORED_PRODUCTS: "Sponsored Products",
  SPONSORED_BRANDS:   "Sponsored Brands",
  SPONSORED_DISPLAY:  "Sponsored Display",
};

function parseMeta(desc: any): Record<string, any> {
  if (!desc) return {};
  if (typeof desc === "object") return desc;
  try { return JSON.parse(desc); } catch { return {}; }
}

function parseCampaignList(cl: any): Record<string, string> {
  if (!cl) return {};
  if (typeof cl === "object") return cl;
  try { return JSON.parse(cl); } catch { return {}; }
}

function parseCriteria(c: any): any[] {
  if (!c) return [];
  if (Array.isArray(c)) return c;
  try { return JSON.parse(c); } catch { return []; }
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="col-md-6 col-sm-12">
      <div
        className="d-flex justify-content-between align-items-center px-3 py-2 rounded"
        style={{ background: "var(--color-surface)" }}
      >
        <span className="text-muted fs-7" style={{ minWidth: 110 }}>{label}</span>
        <span className="fw-semibold fs-7 text-end">{value ?? "-"}</span>
      </div>
    </div>
  );
}

interface Props {
  show: boolean;
  onHide: () => void;
  data: Record<string, any> | null;
  loading?: boolean;
  /** The marketplace's currency sign (bid limits are stored in its currency). */
  currencySign?: string;
}

const ViewStrategyModal = ({ show, onHide, data, loading, currencySign = "$" }: Props) => {
  const money = (v: unknown) => formatMoneyCents(Number(v), currencySign);
  const meta = parseMeta(data?.description);
  const campaigns = parseCampaignList(data?.campaign_list);
  const campaignNames = Object.values(campaigns) as string[];
  const subRules: any[] = data?.sub_rule_list ?? [];

  const isTemplate = data?.marketplace_id === "ALL";

  return (
    <Modal
      title="Strategy Details"
      open={show}
      onCancel={onHide}
      footer={null}
      width={780}
      centered
      destroyOnClose
    >
      {loading ? (
        <div className="text-center py-12">
          <div className="spinner-border text-primary" role="status" />
        </div>
      ) : !data ? null : (
        <div style={{ maxHeight: 640, overflowY: "auto", paddingRight: 4 }}>

          {/* ── Header ─────────────────────────────────── */}
          <div
            className="d-flex align-items-start gap-3 p-4 mb-4"
            style={{ background: "#161616", borderRadius: 8 }}
          >
            <div className="flex-grow-1">
              <div className="fs-4 fw-bold" style={{ lineHeight: 1.3 }}>
                {data.name}
              </div>
              {meta.preset_name && meta.preset_name !== data.name && (
                <div className="text-muted fs-7 mt-1">{meta.preset_name}</div>
              )}
              {isTemplate && (
                <div className="mt-2">
                  <Tag color="blue" style={{ fontSize: 11 }}>Broadcast Template</Tag>
                </div>
              )}
            </div>
            <Tag
              color={data.rule_status === "ACTIVE" ? "success" : "default"}
              style={{ fontSize: 13, flexShrink: 0 }}
            >
              {data.rule_status === "ACTIVE" ? "Active" : "Paused"}
            </Tag>
          </div>

          {/* ── Meta fields ────────────────────────────── */}
          <div className="row g-2 mb-4">
            <Field
              label="Target ACoS"
              value={meta.target_acos != null ? `${meta.target_acos}%` : undefined}
            />
            <Field
              label="Break-even ACoS"
              value={meta.break_even != null ? `${meta.break_even}%` : undefined}
            />
            <Field
              label="Bid Floor"
              value={meta.bid_floor != null ? money(meta.bid_floor) : undefined}
            />
            <Field
              label="Bid Ceiling"
              value={meta.bid_ceiling != null ? money(meta.bid_ceiling) : undefined}
            />
            <Field
              label="Ad Type"
              value={AD_TYPE_LABELS[meta.ad_type] ?? meta.ad_type}
            />
            <Field
              label="Marketplace"
              value={data.marketplace_name || data.marketplace_id}
            />
            {meta.lookback_days != null && (
              <Field label="Lookback Period" value={`${meta.lookback_days} days`} />
            )}
            {meta.run_every_days != null && (
              <Field
                label="Runs Every"
                value={`${meta.run_every_days} day${meta.run_every_days !== 1 ? "s" : ""}`}
              />
            )}
          </div>

          {/* ── Campaign list ──────────────────────────── */}
          <Divider style={{ margin: "12px 0" }} />
          <div className="mb-4">
            <div className="fw-semibold mb-2 d-flex align-items-center gap-2">
              Campaigns
              {campaignNames.length > 0 && (
                <Tag>{campaignNames.length} campaigns</Tag>
              )}
            </div>
            {campaignNames.length === 0 ? (
              <div className="text-muted fs-7">
                {isTemplate
                  ? "Broadcast template, campaigns are applied per client account"
                  : "No campaigns assigned"}
              </div>
            ) : (
              <div
                style={{
                  maxHeight: 140,
                  overflowY: "auto",
                  border: "1px solid var(--color-border)",
                  borderRadius: 6,
                }}
              >
                {campaignNames.map((name, i) => (
                  <div
                    key={i}
                    className="px-3 py-2 fs-7"
                    style={{
                      borderBottom:
                        i < campaignNames.length - 1
                          ? "1px solid var(--color-border)"
                          : "none",
                    }}
                  >
                    {name}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* ── Strategy tiers ─────────────────────────── */}
          {subRules.length > 0 && (
            <>
              <Divider style={{ margin: "12px 0" }} />
              <div className="fw-semibold mb-3">
                Strategy Tiers
                <span className="text-muted fs-7 ms-2">({subRules.length} tiers)</span>
              </div>
              {subRules.map((sub, i) => {
                const criteria = parseCriteria(sub.criteria);
                const actionLabel =
                  BID_ACTION_LABELS[sub.bid_change_type] || sub.bid_change_type;
                const hasBidPct = sub.bid_change_type?.includes("percent");

                return (
                  <div
                    key={i}
                    className="p-3 mb-3"
                    style={{
                      background: "var(--color-surface)",
                      borderRadius: 6,
                      border: "1px solid var(--color-border)",
                    }}
                  >
                    <div className="d-flex align-items-center justify-content-between mb-2">
                      <span className="fw-semibold fs-7">{sub.rule_name}</span>
                      <Tag color="#E5484D" style={{ fontSize: 11 }}>
                        Tier {i + 1}
                      </Tag>
                    </div>

                    {/* Conditions */}
                    {criteria.length > 0 && (
                      <div className="mb-2 d-flex flex-wrap gap-2">
                        {criteria.map((c, ci) => (
                          <span
                            key={ci}
                            className="px-2 py-1 rounded fs-8"
                            style={{
                              background: "rgba(255,255,255,0.06)",
                              border: "1px solid var(--color-border)",
                            }}
                          >
                            <span className="text-muted">
                              {ci === 0 ? "If" : "And"}
                            </span>{" "}
                            <strong>{c.attribute}</strong>{" "}
                            {c.operator}{" "}
                            <strong>{c.value}</strong>
                            {c.attribute?.toLowerCase().includes("acos") ? "%" : ""}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Action */}
                    <div className="fs-8 text-muted">
                      <span className="me-1">→</span>
                      <strong className="text-body">{actionLabel}</strong>
                      <span className="ms-1 text-body">
                        {sub.bid_value}
                        {hasBidPct ? "%" : ""}
                      </span>
                      {(sub.min_bid != null || sub.max_bid != null) && (
                        <span className="ms-2">
                          · Floor{" "}
                          <strong>{sub.min_bid != null ? money(sub.min_bid) : "-"}</strong> / Ceiling{" "}
                          <strong>{sub.max_bid != null ? money(sub.max_bid) : "-"}</strong>
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>
      )}
    </Modal>
  );
};

export default ViewStrategyModal;
