import { InputNumber, Modal, Switch } from "antd";
import { useEffect, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";

/**
 * Day parting on/off and the two limits on any multiplier it writes.
 *
 * Sends ONLY its own three fields — never `mode` or the bid settings, which belong to other
 * dialogs on this page; echoing them back would undo a change made there.
 */
const DaypartingSettingsModal = ({
  open,
  onClose,
  onSaved,
  marketplaceId,
  settings,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (next: any) => void;
  marketplaceId: string | null;
  settings: any;
}) => {
  const [enabled, setEnabled] = useState(false);
  const [minMult, setMinMult] = useState<number | null>(0.6);
  const [maxMult, setMaxMult] = useState<number | null>(1.4);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setEnabled(Boolean(settings?.dayparting_enabled));
    setMinMult(settings?.dayparting_min_mult ?? 0.6);
    setMaxMult(settings?.dayparting_max_mult ?? 1.4);
  }, [open, settings]);

  const hasCeiling = settings?.bid_ceiling != null;

  const save = async () => {
    if (!marketplaceId) return;
    if (enabled && !hasCeiling) {
      DisplayNotification("error", "Error", "Set your bid floor and ceiling first — day parting never raises a bid above the ceiling.");
      return;
    }
    if (!minMult || !maxMult || minMult > 1 || maxMult < 1) {
      DisplayNotification("error", "Error", "The lowest multiplier must be 1 or less, and the highest 1 or more.");
      return;
    }
    setSaving(true);
    const res = await httpClient.put<any>("autopilot/settings", {
      marketplace_id: marketplaceId,
      dayparting_enabled: enabled,
      dayparting_min_mult: minMult,
      dayparting_max_mult: maxMult,
    }, true);
    setSaving(false);
    if (!res.status) {
      DisplayNotification("error", "Error", (res as any)?.message);
      return;
    }
    DisplayNotification(
      "success", "Saved",
      enabled
        ? "Day parting is on. The first plan is made once two weeks of hourly data are in."
        : "Day parting is off. Its schedules were removed and bids returned to their original values.",
    );
    onSaved((res.data as any)?.data ?? null);
    onClose();
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      onOk={save}
      confirmLoading={saving}
      okText={saving ? "Saving…" : "Save"}
      width={620}
      title="Day parting by our AI"
    >
      <p className="text-muted fs-7 mb-5">
        Learns which hours of the week convert best for each Sponsored Products campaign, from its
        own hourly data, and raises or lowers bids hour by hour. Campaigns you already schedule by
        hand are left alone.
      </p>

      <div className="d-flex align-items-center justify-content-between border rounded p-4 mb-5">
        <div>
          <div className="fw-bold fs-6">Day parting</div>
          <div className="text-muted fs-8">Off by default. Switching it off removes its schedules and restores bids.</div>
        </div>
        <Switch checked={enabled} onChange={setEnabled} />
      </div>

      <div className="row g-5">
        <div className="col-md-6">
          <label className="fs-7 fw-bold mb-2 d-block">Lowest multiplier</label>
          <InputNumber className="w-100" size="large" min={0.1} max={1} step={0.05}
            value={minMult} onChange={(v) => setMinMult(v as number)} />
          <div className="text-muted fs-8 mt-2">0.6 = the weakest hours bid at 60% of normal, never below your bid floor.</div>
        </div>
        <div className="col-md-6">
          <label className="fs-7 fw-bold mb-2 d-block">Highest multiplier</label>
          <InputNumber className="w-100" size="large" min={1} max={3} step={0.05}
            value={maxMult} onChange={(v) => setMaxMult(v as number)} />
          <div className="text-muted fs-8 mt-2">1.4 = the best hours bid up to 140%, never above your bid ceiling.</div>
        </div>
      </div>

      {enabled && !hasCeiling && (
        <div className="alert alert-warning py-3 px-4 fs-8 mt-5 mb-0">
          Set your bid floor and ceiling under <strong>Bid strategies</strong> first — day parting
          never cuts a bid below the floor or raises one above the ceiling.
        </div>
      )}
    </Modal>
  );
};

export default DaypartingSettingsModal;
