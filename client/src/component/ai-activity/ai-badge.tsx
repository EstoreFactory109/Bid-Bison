import { Tag, Tooltip } from "antd";
import { useEffect, useState } from "react";
import { httpClient } from "../../core/api/httpClient";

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

/** Latest AI decision per entity id, for the rows on screen. */
export function useAiBadges(marketplaceId: string | null | undefined, ids: string[]): Record<string, AiBadgeInfo> {
  const [map, setMap] = useState<Record<string, AiBadgeInfo>>({});
  const key = ids.join(",");

  useEffect(() => {
    if (!marketplaceId || !key) { setMap({}); return; }
    let live = true;
    (async () => {
      const res = await httpClient.get<any>("ai-activity/entities", { marketplace_id: marketplaceId, ids: key }, true);
      if (live) setMap(res.status ? ((res.data as any)?.data?.decisions ?? {}) : {});
    })();
    return () => { live = false; };
  }, [marketplaceId, key]);

  return map;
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
