/**
 * CampaignRowAutomationCell
 * Per-row inline automation — single toggle + grouped dropdown (AI Strategies + Rules).
 * Mirrors the top-bar automation control but scoped to one campaign.
 * Self-contained — remove the import + automationColumns spread to disable the feature.
 */
import { useState } from "react";
import { Input, Modal, Select, Switch, Tooltip } from "antd";
import { MakeApiCall } from "../../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../../config";
import { useStrategyOwner, withOwnerChoice } from "../../../ai-strategies/lib/strategy-conflict-modal";

export interface RowRuleOption {
  value: string;
  label: string;
  kind: "preset" | "rule" | "strategy";
  adType?: string;
  needsBreakEven?: boolean;
  raw?: any;
}

interface Props {
  campaign: any;
  options: RowRuleOption[];
  optionsLoading: boolean;
  marketplace_id: string;
}

export const CampaignRowAutomationCell = ({
  campaign,
  options,
  optionsLoading,
  marketplace_id,
}: Props) => {
  const [on, setOn] = useState(false);
  const [selected, setSelected] = useState<RowRuleOption | null>(null);
  const [applying, setApplying] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [targetAcos, setTargetAcos] = useState("");
  const [breakEven, setBreakEven] = useState("");

  const campaignAdType = String(
    campaign?.ad_type || campaign?.campaign_type || ""
  ).toUpperCase();

  // Filter options to those compatible with this campaign's ad_type
  const filteredOptions = options.filter(
    (o) => !o.adType || String(o.adType).toUpperCase() === campaignAdType
  );

  const handleToggle = (v: boolean) => {
    setOn(v);
    if (!v) setSelected(null);
  };

  const strategyOwner = useStrategyOwner();
  const doApplyRule = async () => {
    if (!selected) return;
    setApplying(true);
    const campaigns: Record<string, string> = {
      [campaign.campaign_id]: campaign.campaign_name || campaign.campaign_id,
    };
    const url = `rule-management/${selected.raw?.id}/add-campaigns`;
    const first = await MakeApiCall(url, "post", { campaigns }, true);
    const response = await withOwnerChoice(strategyOwner.ask, first, `"${selected.raw?.name ?? "this strategy"}"`,
      [String(campaign.campaign_id)], (_keep, take) => MakeApiCall(url, "post", { campaigns, take_over_campaign_ids: take }, true));
    setApplying(false);
    if (!response) return;
    if (response?.status) {
      DisplayNotification("success", "Applied", "Rule applied to campaign.");
      setSelected(null);
      setOn(false);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const doApplyPreset = async () => {
    const acos = Number(targetAcos);
    if (!acos || acos <= 0) {
      DisplayNotification("error", "Error", "Please enter a valid Target ACoS.");
      return;
    }
    if (selected?.needsBreakEven && (!breakEven || Number(breakEven) <= 0)) {
      DisplayNotification("error", "Error", "This strategy requires a Break-even ACoS.");
      return;
    }
    setApplying(true);
    const presetBody = {
      preset_key: selected?.raw?.key,
      marketplace_id,
      campaigns: [{ campaign_id: campaign.campaign_id, campaign_name: campaign.campaign_name }],
      target_acos: acos,
      break_even: breakEven ? Number(breakEven) : undefined,
      activate: true,
      run_now: false,
    };
    const first = await MakeApiCall("rule-presets/bulk-apply", "post", presetBody, true);
    const response = await withOwnerChoice(strategyOwner.ask, first, `"${selected?.raw?.name ?? "this strategy"}"`,
      [String(campaign.campaign_id)],
      (_keep, take) => MakeApiCall("rule-presets/bulk-apply", "post", { ...presetBody, take_over_campaign_ids: take }, true));
    setApplying(false);
    if (!response) { setModalOpen(false); return; }
    setModalOpen(false);
    setTargetAcos("");
    setBreakEven("");
    if (response?.status) {
      DisplayNotification("success", "Applied", "AI Strategy applied to campaign.");
      setSelected(null);
      setOn(false);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const handleApply = () => {
    if (!selected) return;
    if (selected.kind === "preset") {
      setModalOpen(true);
    } else {
      doApplyRule();
    }
  };

  if (!on) {
    return (
      <Switch size="small" checked={false} onChange={handleToggle} />
    );
  }

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "nowrap" }}>
        <Switch size="small" checked={on} onChange={handleToggle} />

        <Select
          size="small"
          style={{ width: 150, flexShrink: 0 }}
          placeholder="Select…"
          popupMatchSelectWidth={false}
          loading={optionsLoading}
          value={selected?.value ?? null}
          onChange={(val) =>
            setSelected(filteredOptions.find((o) => o.value === val) ?? null)
          }
          options={[
            {
              label: "Your Strategies",
              options: filteredOptions
                .filter((o) => o.kind === "strategy")
                .map((o) => ({ value: o.value, label: o.label })),
            },
            {
              label: "AI Strategies",
              options: filteredOptions
                .filter((o) => o.kind === "preset")
                .map((o) => ({ value: o.value, label: o.label })),
            },
            {
              label: "My Rules",
              options: filteredOptions
                .filter((o) => o.kind === "rule")
                .map((o) => ({ value: o.value, label: o.label })),
            },
          ]}
          allowClear
          onClear={() => setSelected(null)}
        />

        <Tooltip title={!selected ? "Choose a strategy or rule" : ""}>
          <span>
            <button
              className="btn btn-primary btn-sm"
              style={{ padding: "1px 8px", fontSize: "11px", flexShrink: 0 }}
              disabled={applying || !selected}
              onClick={handleApply}
            >
              {applying ? "…" : "Apply"}
            </button>
          </span>
        </Tooltip>
      </div>
      {strategyOwner.modal}

      <Modal
        open={modalOpen}
        title={`Apply: ${selected?.label ?? ""}`}
        onCancel={() => { setModalOpen(false); setTargetAcos(""); setBreakEven(""); }}
        onOk={doApplyPreset}
        okText={applying ? "Applying…" : "Apply"}
        okButtonProps={{ disabled: applying, loading: applying }}
        width={380}
      >
        <div className="mb-3">
          <label className="form-label fw-semibold">
            Target ACoS (%)<span className="text-danger"> *</span>
          </label>
          <Input
            type="number"
            min={1}
            max={200}
            placeholder="e.g. 25"
            value={targetAcos}
            onChange={(e) => setTargetAcos(e.target.value)}
            suffix="%"
          />
        </div>
        {selected?.needsBreakEven && (
          <div className="mb-3">
            <label className="form-label fw-semibold">
              Break-even ACoS (%)<span className="text-danger"> *</span>
            </label>
            <Input
              type="number"
              min={1}
              max={200}
              placeholder="e.g. 35"
              value={breakEven}
              onChange={(e) => setBreakEven(e.target.value)}
              suffix="%"
            />
          </div>
        )}
      </Modal>
    </>
  );
};
