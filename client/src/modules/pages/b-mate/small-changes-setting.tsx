/**
 * "Ask me before small changes": per admin, stored on the server (GET/PUT bmate/settings).
 * Off by default: small, easy-to-undo changes run straight away, as before. On: every change
 * waits for Confirm.
 */
import { Switch, Tooltip } from "antd";
import { useEffect, useState } from "react";
import { httpClient } from "../../../core/api/httpClient";
import { DisplayNotification } from "../../../config";

export interface BmateSettings { confirm_small_changes: boolean; small_changes_switched_off: boolean }

export function useBmateSettings() {
  const [settings, setSettings] = useState<BmateSettings | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    httpClient.get<any>("bmate/settings", {}, true)
      .then((res) => { if (live && res?.status) setSettings(res.data?.data ?? null); })
      .catch(() => undefined);
    return () => { live = false; };
  }, []);
  const setConfirmSmall = async (value: boolean): Promise<void> => {
    const before = settings;
    setSettings((s) => (s ? { ...s, confirm_small_changes: value } : { confirm_small_changes: value, small_changes_switched_off: false }));
    setSaving(true);
    try {
      const res = await httpClient.put<any>("bmate/settings", { confirm_small_changes: value }, true);
      if (res?.status) setSettings(res.data?.data ?? null);
      else { setSettings(before); DisplayNotification("error", "Not saved", (res as { message?: string } | undefined)?.message || "Please try again."); }
    } catch {
      setSettings(before);
      DisplayNotification("error", "Not saved", "Please try again.");
    } finally {
      setSaving(false);
    }
  };
  return { settings, saving, setConfirmSmall };
}

export function SmallChangesSwitch() {
  const { settings, saving, setConfirmSmall } = useBmateSettings();
  if (!settings) return null;
  const forcedOff = settings.small_changes_switched_off;
  return (
    <Tooltip title={forcedOff
      ? "Small changes are switched off on the server: every change waits for Confirm."
      : "On: every change waits for your Confirm. Off: small, easy-to-undo changes (bids or budgets within 20%, pausing up to 20 items) run straight away."}>
      <span className="d-inline-flex align-items-center gap-1">
        <Switch
          size="small"
          aria-label="Ask me before small changes"
          checked={forcedOff || settings.confirm_small_changes}
          disabled={forcedOff}
          loading={saving}
          onChange={(v) => void setConfirmSmall(v)}
        />
        Ask me before small changes
      </span>
    </Tooltip>
  );
}
