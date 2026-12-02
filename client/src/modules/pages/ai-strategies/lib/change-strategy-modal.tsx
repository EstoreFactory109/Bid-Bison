import { Button, InputNumber, Modal, Radio } from "antd";
import { useEffect, useMemo, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";

/**
 * "Change strategy" — switch an applied strategy to another preset, keeping its campaigns.
 *
 * Only presets for the same kind of campaign are offered (a Sponsored Brands preset cannot
 * drive Sponsored Products campaigns). The seller's targets are carried over and can be
 * adjusted; break-even is asked for only by the preset that needs it.
 */
export default function ChangeStrategyModal({
  strategy, presets, currencySign, onClose, onChanged,
}: {
  strategy: any | null;
  presets: any[];
  currencySign: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const adType = strategy?.ad_type || "SPONSORED_PRODUCTS";
  const options = useMemo(
    () => (presets || []).filter((p: any) => (p?.ad_type || "SPONSORED_PRODUCTS") === adType),
    [presets, adType],
  );

  const [picked, setPicked] = useState<string | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const [breakEven, setBreakEven] = useState<number | null>(null);
  const [floor, setFloor] = useState<number | null>(null);
  const [ceiling, setCeiling] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!strategy) return;
    setPicked(null);
    setTarget(strategy.target_acos ?? null);
    setBreakEven(strategy.break_even ?? null);
    setFloor(strategy.bid_floor ?? null);
    setCeiling(strategy.bid_ceiling ?? null);
  }, [strategy]);

  if (!strategy) return null;

  const choice = options.find((p: any) => p.key === picked);
  const needsBE = Boolean(choice?.needs_break_even);
  const problem = !choice ? "Pick the new strategy."
    : !(target && target > 0) ? "Type your target ACoS."
    : needsBE && !(breakEven && breakEven > 0) ? "This one needs your break-even ACoS."
    : floor != null && ceiling != null && ceiling <= floor ? "The highest bid must be more than the lowest bid."
    : null;

  const save = async () => {
    if (problem || !choice) return;
    setSaving(true);
    const res = await httpClient.put<any>(`rule-presets/${strategy.id}/change`, {
      marketplace_id: strategy.marketplace_id,
      preset_key: choice.key,
      target_acos: target,
      ...(needsBE ? { break_even: breakEven } : {}),
      ...(floor != null ? { bid_floor: floor } : {}),
      ...(ceiling != null ? { bid_ceiling: ceiling } : {}),
    }, true);
    setSaving(false);
    if (!res.status) {
      DisplayNotification("error", "Could not change it", (res as any)?.message || "Please try again.");
      return;
    }
    DisplayNotification("success", "Strategy changed", (res as any)?.data?.message || `Switched to ${choice.name}.`);
    onChanged();
  };

  return (
    <Modal open onCancel={() => !saving && onClose()} footer={null} width={720} title="Change strategy" centered>
      <div className="text-muted fs-7 mb-4">
        Your campaigns stay the same. Only the way bids are moved changes, starting from the next run.
      </div>

      <div className="d-flex flex-column gap-2 mb-5" style={{ maxHeight: 360, overflowY: "auto" }}>
        {options.map((p: any) => {
          const current = p.key === strategy.preset_key;
          const active = picked === p.key;
          return (
            <div
              key={p.key}
              role="button"
              tabIndex={0}
              onClick={() => !current && setPicked(p.key)}
              onKeyDown={(e) => { if (!current && (e.key === "Enter" || e.key === " ")) setPicked(p.key); }}
              className={`rounded border px-4 py-3 ${active ? "border-primary bg-light-primary" : "border-gray-300"}`}
              style={{ cursor: current ? "default" : "pointer", opacity: current ? 0.6 : 1 }}
            >
              <div className="d-flex align-items-center gap-2">
                <Radio checked={active} disabled={current} />
                <span className="fs-6 fw-semibold">{p.name}</span>
                {current && <span className="badge badge-light">In use now</span>}
                {p.recommended && !current && <span className="badge badge-light-success">Recommended</span>}
              </div>
              {p.tagline && <div className="text-muted fs-7 ms-6">{p.tagline}</div>}
            </div>
          );
        })}
      </div>

      <div className="d-flex flex-wrap gap-4 mb-4">
        <div>
          <div className="fw-semibold mb-1">Target ACoS</div>
          <InputNumber min={1} max={300} suffix="%" value={target} onChange={(v) => setTarget(v == null ? null : Number(v))} style={{ width: 130 }} />
        </div>
        {needsBE && (
          <div>
            <div className="fw-semibold mb-1">Break-even ACoS</div>
            <InputNumber min={1} max={300} suffix="%" value={breakEven} onChange={(v) => setBreakEven(v == null ? null : Number(v))} style={{ width: 130 }} />
          </div>
        )}
        <div>
          <div className="fw-semibold mb-1">Lowest bid</div>
          <InputNumber min={0.01} step={0.05} precision={2} prefix={currencySign} value={floor} onChange={(v) => setFloor(v == null ? null : Number(v))} style={{ width: 130 }} />
        </div>
        <div>
          <div className="fw-semibold mb-1">Highest bid</div>
          <InputNumber min={0.01} step={0.05} precision={2} prefix={currencySign} value={ceiling} onChange={(v) => setCeiling(v == null ? null : Number(v))} style={{ width: 130 }} />
        </div>
      </div>

      {problem && <div className="text-warning fs-7 mb-3">{problem}</div>}
      <div className="d-flex gap-3 justify-content-end">
        <Button onClick={onClose} disabled={saving}>Cancel</Button>
        <Button type="primary" loading={saving} disabled={!!problem} onClick={save}>
          {choice ? `Switch to ${choice.name}` : "Switch"}
        </Button>
      </div>
    </Modal>
  );
}
