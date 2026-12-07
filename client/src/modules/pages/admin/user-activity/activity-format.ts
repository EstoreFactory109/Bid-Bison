/**
 * Formatting for the admin User Activity page. All times from the API are Unix seconds.
 * Separate from the log pages' date formats: "last active" needs seconds for someone who just
 * left and days for someone who left last week.
 */

export type ActorKind = "owner" | "admin" | "account_manager" | "agency";

/** "12s ago", "5m ago", "3h ago", "2d ago"; null for nothing. */
export const formatLastActive = (sec: number | null | undefined, nowMs = Date.now()): string | null => {
  if (!sec) return null;
  const secs = Math.max(0, Math.round(nowMs / 1000 - Number(sec)));
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
};

/** Time spent: "45s", "3m 20s", "1h 05m". */
export const formatDuration = (seconds: number | null | undefined): string => {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
};

/** Time on one page: "<5s" for a glance rather than a misleading "0s". */
export const formatPageTime = (seconds: number): string =>
  Math.round(Number(seconds) || 0) < 5 ? "<5s" : formatDuration(seconds);

export const isStaffActor = (kind: ActorKind | undefined): boolean =>
  kind === "admin" || kind === "account_manager" || kind === "agency";

/** Who made a visit that was not the customer's own. */
export const actorLabel = (actor: { kind: ActorKind; name: string | null } | undefined): string | null => {
  const by = actor?.name ? `: ${actor.name}` : "";
  switch (actor?.kind) {
    case "admin": return `Viewed by admin${by}`;
    case "account_manager": return `Viewed by account manager${by}`;
    case "agency": return `Viewed by agency${by}`;
    default: return null;
  }
};
