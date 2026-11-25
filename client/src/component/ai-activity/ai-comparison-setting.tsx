import { Switch, Tooltip } from "antd";
import { useEffect, useState } from "react";
import { httpClient } from "../../core/api/httpClient";
import { DisplayNotification } from "../../config";

/**
 * The comparison group switch (ai_settings.holdout_off). On: a small share of keywords is left
 * unchanged so the AI's real effect can be measured. Off: every keyword can be changed, and the
 * effect shows as "not measured" (the before/after figures stay).
 */
export default function AiComparisonSetting({ marketplaceId }: { marketplaceId: string | null | undefined }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!marketplaceId) { setEnabled(null); return; }
    let live = true;
    (async () => {
      const res = await httpClient.get<any>("ai-activity/settings", { marketplace_id: marketplaceId }, true);
      if (live) setEnabled(res.status ? (res.data as any)?.data?.holdout_enabled !== false : null);
    })();
    return () => { live = false; };
  }, [marketplaceId]);

  if (enabled == null) return null;

  const change = async (v: boolean) => {
    setSaving(true);
    const res = await httpClient.put<any>("ai-activity/settings", { marketplace_id: marketplaceId, holdout_enabled: v }, true);
    setSaving(false);
    if (res.status === false) {
      DisplayNotification("error", "Not saved", res.message);
      return;
    }
    setEnabled(v);
    DisplayNotification("success", "Saved", (res.data as any)?.message);
  };

  return (
    <div className="d-flex align-items-start gap-3 mt-4">
      <Switch size="small" checked={enabled} loading={saving} onChange={change} />
      <span className="fs-7 text-gray-700">
        Comparison group{" "}
        <Tooltip title="A small share of keywords (5%, or 3% on very large accounts; never your top spenders) is left unchanged, so the AI's real effect can be measured against them. It changes every 90 days.">
          <i className="fas fa-info-circle text-muted" />
        </Tooltip>
        <span className="text-muted d-block fs-8">
          {enabled
            ? "On: a few keywords are left unchanged to measure what the AI really does."
            : "Off: the AI can change every keyword. Its effect is not measured, only before and after."}
        </span>
      </span>
    </div>
  );
}
