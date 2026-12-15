/**
 * "Added by" on the Manage negatives page, in words. The server reads it from History and the
 * harvest rule's log (backend utils/negative-origin.util.ts); this only words it. Pure, for
 * the tests.
 */
import { whoDidIt } from "../../../history/lib/describe";
import { formatDay, formatMoneyCents } from "../../../../../utils/format";

export interface NegativeOrigin {
  /** History's source; `autopilot` when Autopilot owns the rule; null = no record. */
  source: string | null;
  source_name: string | null;
  /** Unix seconds. */
  added_at: number | null;
  trigger: {
    clicks: number | null;
    spend: number | null;
    sales: number | null;
    from: string;
    to: string;
    campaign_name: string | null;
  } | null;
  moved_to: { campaign_name: string | null } | null;
  review: boolean;
}

/** The page's "Added by" filter. Values are the server's (parseAddedBy). */
export const ADDED_BY_OPTIONS = [
  { label: "Added by anyone", value: "" },
  { label: "Added by Autopilot", value: "autopilot" },
  { label: "Autopilot, short terms to review", value: "autopilot_review" },
  { label: "Added by Bid Bison rules", value: "rule" },
  { label: "Added by you", value: "you" },
  { label: "Added by the Bid Bison team", value: "team" },
  { label: "Amazon console or before Bid Bison", value: "unknown" },
];

/** The filter value of `?added_by=` (only a known one). */
export function addedByParam(search: string): string {
  const v = new URLSearchParams(search).get("added_by") ?? "";
  return ADDED_BY_OPTIONS.some((o) => o.value === v) ? v : "";
}

/** Who added it, in a few words. No record = made outside Bid Bison or before it kept History. */
export function addedByLabel(o: NegativeOrigin | null | undefined): string {
  if (!o?.source) return "Amazon console or before Bid Bison";
  if (o.source === "autopilot") return "Autopilot";
  if (o.source === "bmate") return "B Mate (Bid Bison team)";
  if (o.source === "outside") return "Amazon console or another tool";
  return whoDidIt({ source: o.source, source_name: o.source_name, undo_of_id: null }).who;
}

/**
 * Why it was added, when known: a moved selling term, or the numbers the rule judged it on
 * ("23 clicks, £5.10 spent, no sales, Nov 9 to Dec 8"). Null when there is nothing to say.
 */
export function addedReason(o: NegativeOrigin | null | undefined, currency: string): string | null {
  if (!o) return null;
  if (o.moved_to) {
    const to = o.moved_to.campaign_name ? `"${o.moved_to.campaign_name}"` : "a manual campaign";
    return `Selling search term moved to ${to}, blocked here so the two campaigns do not compete.`;
  }
  const t = o.trigger;
  if (!t) return null;
  const parts: string[] = [];
  if (t.clicks != null) parts.push(`${t.clicks} click${t.clicks === 1 ? "" : "s"}`);
  if (t.spend != null) parts.push(`${formatMoneyCents(t.spend, currency)} spent`);
  if (t.sales != null) parts.push(t.sales > 0 ? `${formatMoneyCents(t.sales, currency)} sales` : "no sales");
  const where = t.campaign_name ? ` in "${t.campaign_name}"` : "";
  return `${parts.join(", ")}${where}, ${formatDay(t.from)} to ${formatDay(t.to)}.`;
}
