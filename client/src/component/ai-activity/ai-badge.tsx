import { Button, Tag, Tooltip } from "antd";
import { useCallback, useEffect, useState } from "react";
import { httpClient } from "../../core/api/httpClient";
import { DisplayNotification } from "../../config";

/**
 * A small badge next to a keyword saying what the AI last decided about it: a bid it changed,
 * a change it is keeping because it worked, or one it is still measuring.
 *
 * Shown ONLY when the AI recorded a decision for that keyword. A keyword the AI looked at and
 * found fine has no decision row, and a badge saying "checked" on a keyword no strategy
 * manages would be untrue — so those simply have no badge.
 */

export interface AiBadgeInfo {
  action: "raise" | "lower" | "measuring" | "kept";
  old_bid: number | null;
  new_bid: number | null;
  reason: string | null;
  at: number;
}

export interface AiEntities {
  /** Latest AI decision per entity id. */
  badges: Record<string, AiBadgeInfo>;
  /** Entity ids the seller locked (the AI never changes them). */
  locked: Set<string>;
  /** Lock or unlock one keyword; resolves true when saved. */
  setLocked: (id: string, locked: boolean, adType?: string | null) => Promise<boolean>;
}

/** Latest AI decision and lock per entity id, for the rows on screen. */
export function useAiEntities(marketplaceId: string | null | undefined, ids: string[]): AiEntities {
  const [map, setMap] = useState<Record<string, AiBadgeInfo>>({});
  const [locked, setLockedIds] = useState<Set<string>>(new Set());
  const key = ids.join(",");

  useEffect(() => {
    if (!marketplaceId || !key) { setMap({}); setLockedIds(new Set()); return; }
    let live = true;
    (async () => {
      const res = await httpClient.get<any>("ai-activity/entities", { marketplace_id: marketplaceId, ids: key }, true);
      if (!live) return;
      const data = res.status ? (res.data as any)?.data : null;
      setMap(data?.decisions ?? {});
      setLockedIds(new Set<string>(Array.isArray(data?.locked) ? data.locked.map(String) : []));
    })();
    return () => { live = false; };
  }, [marketplaceId, key]);

  const setLocked = useCallback(async (id: string, lock: boolean, adType?: string | null) => {
    if (!marketplaceId) return false;
    const res = await httpClient.put<any>("ai-activity/locks", { marketplace_id: marketplaceId, ids: [id], locked: lock, ad_type: adType ?? null }, true);
    if (res.status === false) {
      DisplayNotification("error", "Not saved", res.message);
      return false;
    }
    setLockedIds((prev) => {
      const next = new Set(prev);
      if (lock) next.add(id); else next.delete(id);
      return next;
    });
    DisplayNotification("success", lock ? "Keyword locked" : "Keyword unlocked", (res.data as any)?.message);
    return true;
  }, [marketplaceId]);

  return { badges: map, locked, setLocked };
}

/** Latest AI decision per entity id, for the rows on screen. */
export function useAiBadges(marketplaceId: string | null | undefined, ids: string[]): Record<string, AiBadgeInfo> {
  return useAiEntities(marketplaceId, ids).badges;
}

/** SP / SB / SD from a stored campaign type (SPONSORED_PRODUCTS...). */
export function adTypeShort(campaignType: unknown): "SP" | "SB" | "SD" | null {
  const t = String(campaignType ?? "").toUpperCase();
  if (t === "SP" || t === "SPONSORED_PRODUCTS") return "SP";
  if (t === "SB" || t === "SPONSORED_BRANDS") return "SB";
  if (t === "SD" || t === "SPONSORED_DISPLAY") return "SD";
  return null;
}

/** A lock next to a keyword: locked keywords are never changed by the AI (strategies or Autopilot). */
export function AiLockToggle({ locked, onChange }: { locked: boolean; onChange: (locked: boolean) => Promise<boolean> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Tooltip title={locked ? "Locked: the AI never changes this keyword. Click to unlock." : "Lock this keyword so the AI never changes it."}>
      <Button
        type="text"
        size="small"
        loading={busy}
        aria-label={locked ? "Unlock keyword" : "Lock keyword"}
        style={{ padding: "0 4px", height: 20, color: locked ? "#d48806" : "#bfbfbf" }}
        onClick={async () => { setBusy(true); await onChange(!locked); setBusy(false); }}
      >
        <i className={`fas ${locked ? "fa-lock" : "fa-lock-open"}`} style={{ color: "inherit", fontSize: 11 }} />
      </Button>
    </Tooltip>
  );
}

const dayText = (unix: number) =>
  new Date(unix * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });

export default function AiBadge({ info }: { info?: AiBadgeInfo }) {
  if (!info) return null;
  let color = "blue";
  let text: string;
  if (info.action === "raise" || info.action === "lower") {
    const pct = info.old_bid && info.new_bid ? Math.round(((info.new_bid - info.old_bid) / info.old_bid) * 100) : null;
    color = info.action === "raise" ? "green" : "orange";
    text = `${pct != null ? `${pct > 0 ? "+" : ""}${pct}%` : info.action === "raise" ? "raised" : "lowered"} · ${dayText(info.at)}`;
  } else if (info.action === "kept") {
    color = "green";
    text = `kept, it's working · ${dayText(info.at)}`;
  } else {
    color = "gold";
    text = `measuring last change · ${dayText(info.at)}`;
  }
  return (
    <Tooltip title={info.reason ?? undefined}>
      <Tag color={color} className="m-0 mt-1" style={{ fontSize: 11 }}>🤖 {text}</Tag>
    </Tooltip>
  );
}
