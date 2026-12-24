import { useEffect, useState } from "react";
import { httpClient } from "../../core/api/httpClient";

/**
 * What the AI's 48-hour checks have done, as the "AI is working" screens show it. Every field
 * comes from a real check row on the server; `last_check` is null until the first check has
 * run, and the UI says so rather than showing a number.
 */

export interface AiCheck {
  id: number;
  at: number;
  trigger: "schedule" | "manual";
  strategies: number;
  campaigns: number;
  /** Campaigns the checked strategies hold (0 on older checks). */
  campaigns_in_scope?: number;
  /** In scope but not looked at, with the reason. */
  skipped_campaigns?: Array<{ campaign_id: string; campaign_name: string | null; reason: string }>;
  seen: number;
  raised: number;
  lowered: number;
  measuring: number;
  kept: number;
  left_alone: number;
  /** Changes held back, with a reason row each (absent on older checks). */
  held?: number;
  /** Spend and no sale yet, not acted on, with a reason row each. */
  watching?: number;
  judged_worked: number;
  judged_flat: number;
  judged_worse: number;
  headline: string | null;
  /** Every checked keyword in exactly one group; `buckets.total` is the number checked. */
  buckets?: AiCheckBuckets;
  /** False for older checks: their groups were rebuilt and their headline does not match them. */
  groups_recorded?: boolean;
}

/** The groups of one check (server utils/ai-check.util.ts CheckBuckets); they add up to `total`. */
export interface AiCheckBuckets {
  total: number;
  on_track: number;
  raised: number;
  lowered: number;
  held: number;
  watching: number;
  kept: number;
  measuring: number;
  yours: number;
  holdout: number;
  not_applied: number;
  other: number;
  held_raises: number | null;
  held_cuts: number | null;
  yours_changed: number;
  yours_locked: number;
}

/** A check's groups; from the columns when the server sent none (older server). */
export function bucketsOf(c: AiCheck): AiCheckBuckets {
  if (c.buckets) return c.buckets;
  const b: AiCheckBuckets = {
    total: 0, on_track: c.left_alone, raised: c.raised, lowered: c.lowered, held: c.held ?? 0, watching: c.watching ?? 0,
    kept: c.kept, measuring: c.measuring, yours: 0, holdout: 0, not_applied: 0, other: 0,
    held_raises: null, held_cuts: null, yours_changed: 0, yours_locked: 0,
  };
  const sum = b.on_track + b.raised + b.lowered + b.held + b.watching + b.kept + b.measuring;
  b.other = Math.max(0, c.seen - sum);
  b.total = sum + b.other;
  return b;
}

export interface AiSummary {
  active: boolean;
  active_strategies: number;
  /** Autopilot is set up and running (not paused) for this marketplace. */
  autopilot_on?: boolean;
  running: boolean;
  last_check: AiCheck | null;
  next_check_at: number | null;
  /** A scheduled check is more than a day late. */
  overdue?: boolean;
  /** The newest check that did not finish, when newer than the last finished one. */
  last_failed_at?: number | null;
  total_checks: number;
  outcomes: { worked: number; flat: number; worse: number };
  /** What an "Ask me first" seller has waiting for their OK; null (or absent, older server) = nothing. */
  approval?: AiApproval | null;
}

/** Server utils/autopilot-approval.util.ts ApprovalWaiting. */
export interface AiApproval {
  plan: { id: number; campaigns: number | null; since: number } | null;
  budget: { action: "pace" | "floor" | "pause"; message: string } | null;
}

/**
 * One request per marketplace at a time: the header pill, the sidebar dot and the approval panel
 * mount together and would otherwise each ask. Only requests still in flight are shared.
 */
const inFlight = new Map<string, Promise<AiSummary | null>>();
function fetchSummary(marketplaceId: string): Promise<AiSummary | null> {
  const running = inFlight.get(marketplaceId);
  if (running) return running;
  const p = httpClient.get<any>("ai-activity/summary", { marketplace_id: marketplaceId }, true)
    .then((res) => (res.status ? ((res.data as any)?.data ?? null) : null))
    .catch(() => null)
    .finally(() => inFlight.delete(marketplaceId));
  inFlight.set(marketplaceId, p);
  return p;
}

/** The marketplace of the header account, for seller sessions only (user_type 3 / 4); else null. */
export function sellerMarketplaceOf(data: any): string | null {
  const userType = String(data?.user_type ?? localStorage.getItem("user_type") ?? "");
  if (userType !== "3" && userType !== "4") return null;
  try {
    const acc = JSON.parse(String(data?.selected_account ?? localStorage.getItem("selected_account") ?? "null"));
    return acc?.marketplace_id ? String(acc.marketplace_id) : null;
  } catch {
    return null;
  }
}

export interface AiDecision {
  id: number;
  action: "raise" | "lower" | "measuring" | "kept" | "held" | "watching" | "not_applied";
  entity_id: string;
  label: string;
  match_type: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  old_bid: number | null;
  new_bid: number | null;
  reason: string | null;
}

/** Loads the summary for one marketplace; re-reads when `refreshKey` changes or the tab regains focus. */
export function useAiSummary(marketplaceId: string | null | undefined, refreshKey = 0): {
  summary: AiSummary | null;
  loading: boolean;
} {
  const [summary, setSummary] = useState<AiSummary | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!marketplaceId) { setSummary(null); return; }
    let live = true;
    const load = async () => {
      setLoading(true);
      const loaded = await fetchSummary(marketplaceId);
      if (!live) return;
      setSummary(loaded);
      setLoading(false);
    };
    void load();
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { live = false; document.removeEventListener("visibilitychange", onVisible); };
  }, [marketplaceId, refreshKey]);

  return { summary, loading };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "3 hours ago", "yesterday", "5 days ago". */
export function agoText(unix: number, nowMs = Date.now()): string {
  const s = Math.max(0, Math.floor(nowMs / 1000) - unix);
  if (s < 90) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${plural(m, "minute")} ago`;
  const h = Math.round(s / 3600);
  if (h < 24) return `${plural(h, "hour")} ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

/** "in 45 hours", "in 2 days", or "due now" once the time has passed. */
export function inText(unix: number, nowMs = Date.now()): string {
  const s = unix - Math.floor(nowMs / 1000);
  if (s <= 0) return "due now";
  const h = Math.round(s / 3600);
  if (h < 1) return "in under an hour";
  if (h < 48) return `in ${plural(h, "hour")}`;
  return `in ${plural(Math.round(s / 86400), "day")}`;
}

export const dateTimeText = (unix: number): string =>
  new Date(unix * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
