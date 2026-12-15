/**
 * Turns one History row into words a seller reads in a glance.
 *
 * The page is written for someone who has never heard "entity", "match type" or "ACoS". Every
 * row is ONE sentence ("Bid for "running shoes" went up"), one before → after pair when there
 * is one, and who did it. Kept pure and in its own file so the wording is tested, not eyeballed.
 */
import { displaySearchTerm, formatMoney } from "../../../../utils/format";

export interface HistoryItem {
  id: number;
  ad_type: string | null;
  entity_type: string;
  entity_id: string | null;
  entity_label: string | null;
  match_type: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  ad_group_name: string | null;
  field: string;
  old_value: string | null;
  new_value: string | null;
  source: string;
  source_name: string | null;
  status: string;
  undo_of_id: number | null;
  undone_at: number | null;
  created_at: number;
  can_undo: boolean;
  cant_undo_reason: string | null;
  /** How many older changes of the same thing and kind there are ("View older changes (N)"). */
  older_count?: number;
  /** What the change did, when there are numbers to say it with. */
  effect?: ChangeEffect | null;
}

export interface EffectStats { days: number; clicks: number; spend: number; sales: number; orders: number; acos: number | null }

export interface ChangeEffect {
  kind: "bid" | "added" | "blocked" | "campaign";
  days: number;
  before: EffectStats | null;
  after: EffectStats | null;
  verdict: "measuring" | "worked" | "flat" | "worse" | null;
  reason: string | null;
  too_soon: boolean;
  /** Blocked terms: whose numbers `before` holds (older servers send neither field). */
  scope?: "campaign" | "account";
  /** Blocked terms: the term was MOVED, added to this manual campaign and blocked here. */
  moved_to?: { campaign_name: string | null; as: "keyword" | "target" } | null;
}

/** The verdict as a small coloured tag. Same words the AI check uses. */
export const VERDICT_LOOK: Record<string, { label: string; color: string }> = {
  worked: { label: "Worked", color: "green" },
  flat: { label: "No real change", color: "default" },
  worse: { label: "Made it worse", color: "red" },
  measuring: { label: "Still measuring", color: "blue" },
  inconclusive: { label: "Inconclusive", color: "default" },
};

/**
 * The tag key for an effect: a "flat" that only means too few clicks to tell (the AI check's
 * "Only N clicks in ..." reason) is inconclusive, not "No real change" (ad expert, Nov 2026), and so
 * is one whose result cannot be put on the bid (too few orders, or clicks that moved against it;
 * reason "Inconclusive: ...", Dec 2026).
 */
export function verdictKey(e: Pick<ChangeEffect, "verdict" | "reason">): string | null {
  if (!e.verdict) return null;
  return e.verdict === "flat" && /^(Only \d+ clicks in |Inconclusive:)/.test(e.reason ?? "") ? "inconclusive" : e.verdict;
}

/**
 * "What did this change do?" as one short line. Pure, for the tests.
 *
 * Numbers per day for sales, so a 3-day "after" is fairly compared with a 14-day "before".
 * Never a claim the numbers do not make: a change from today says it is too soon.
 */
export function effectLine(e: ChangeEffect | null | undefined, currency: string): string | null {
  if (!e) return null;
  const money = (n: number): string => formatMoney(n, currency);
  const perDay = (s: EffectStats): number => (s.days > 0 ? s.sales / s.days : 0);
  const acos = (s: EffectStats | null): string => (s?.acos != null ? `${s.acos}%` : "no sales");
  const days = (n: number): string => `${n} day${n === 1 ? "" : "s"}`;

  if (e.kind === "blocked") {
    const b = e.before;
    const orders = (n: number): string => `${n} order${n === 1 ? "" : "s"}`;
    // Whose numbers: the campaign it was blocked in (today's servers), the whole account (a row
    // with no campaign), or unsaid (an older server, which summed the whole account).
    const where = e.scope === "campaign" ? " in this campaign" : e.scope === "account" ? " across your account" : "";
    if (e.moved_to) {
      const to = e.moved_to.campaign_name ? `the manual campaign "${e.moved_to.campaign_name}"` : "a manual campaign";
      const what = e.moved_to.as === "target" ? "a product target" : "a keyword";
      const sold = b && (b.spend > 0 || b.orders > 0)
        ? ` In the month before, it cost ${money(b.spend)} for ${orders(b.orders)}${where}.`
        : "";
      return `It was added as ${what} in ${to}, and blocked here so the two campaigns do not compete for it.${sold}`;
    }
    if (!b || (b.spend === 0 && b.clicks === 0)) return `It had no spend${where} in the month before it was blocked.`;
    return `In the month before it was blocked it cost ${money(b.spend)} for ${orders(b.orders)}${where}. It costs nothing${where ? " here" : ""} now.`;
  }
  if (e.too_soon || !e.after) return "Too soon to tell: Amazon's numbers for the days after this change have not arrived yet.";
  const a = e.after;
  if (e.kind === "added") {
    if (a.clicks === 0) return `No clicks yet in ${days(a.days)} since it was added.`;
    return `In ${days(a.days)} since it was added: ${a.clicks} clicks, ${a.orders} orders, ${money(a.sales)} sales, ACoS ${acos(a)}.`;
  }
  const b = e.before;
  if (!b) return null;
  if (e.kind === "campaign") {
    return `In ${days(a.days)} since: spend ${money(b.spend / Math.max(1, b.days))} → ${money(a.spend / Math.max(1, a.days))} a day, ` +
      `sales ${money(perDay(b))} → ${money(perDay(a))} a day, ACoS ${acos(b)} → ${acos(a)}.`;
  }
  const line = `In ${days(a.days)} since: ACoS ${acos(b)} → ${acos(a)}, sales ${money(perDay(b))} → ${money(perDay(a))} a day, ${a.clicks} clicks.`;
  // Still measuring: say what the verdict waits for ("1 of 7 days and 3 of 20 clicks so far").
  return e.verdict === "measuring" && e.reason ? `${line} ${e.reason}` : line;
}

/** What kind of change it was — picks the icon and its colour. */
export type ChangeKind = "up" | "down" | "paused" | "on" | "added" | "blocked" | "removed" | "schedule" | "other";

export interface Described {
  kind: ChangeKind;
  /** The sentence. Quoted names are part of it. */
  title: string;
  /** "$0.50 → $0.65", or null when there is no before/after to show. */
  fromTo: { from: string; to: string } | null;
  /** "You" / "Bid Bison" plus, when known, which rule. */
  who: string;
  /** Whether a person (the seller) made it, for the little face/robot icon. */
  byYou: boolean;
}

const q = (s: string | null | undefined): string => (s ? `"${s}"` : "");

const money = (v: string | null, currency: string): string => {
  const n = Number(v);
  return v == null || !Number.isFinite(n) ? "?" : `${currency}${n.toFixed(2)}`;
};

/** The thing that changed, as a seller would name it. */
export function thingName(i: Pick<HistoryItem, "entity_type" | "entity_label" | "campaign_name">): string {
  const label = i.entity_label;
  switch (i.entity_type) {
    case "keyword":          return label ? `keyword ${q(label)}` : "a keyword";
    // The server words product targets ("Product B0F7LRFLK3", "Views remarketing, 90 days",
    // backend utils/target-label.util.ts entityLabelFor), so they are not quoted again.
    case "target":           return label ? `target ${displaySearchTerm(label)}` : "a product target";
    case "negative_keyword": return label ? q(label) : "a search term";
    case "negative_target":  return label ? displaySearchTerm(label) : "a product";
    case "campaign":         return `campaign ${q(label ?? i.campaign_name) || ""}`.trim();
    case "ad_group":         return label ? `ad group ${q(label)}` : "an ad group";
    case "portfolio":        return label ? `portfolio ${q(label)}` : "a portfolio";
    case "product_ad":       return label ? `the ad for product ${label}` : "a product ad";
    case "schedule":         return label ? `time schedule ${q(label)}` : "a time schedule";
    default:                 return label ? q(label) : "something";
  }
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export function whoDidIt(i: Pick<HistoryItem, "source" | "source_name" | "undo_of_id">): { who: string; byYou: boolean } {
  if (i.source === "you") return { who: i.undo_of_id ? "You (undo)" : "You", byYou: true };
  // Made by the Bid Bison team through B Mate. Which admin is kept on our side only.
  if (i.source === "bmate") return { who: "Bid Bison team", byYou: false };
  // Found on Amazon, not made by Bid Bison: the Amazon console, Amazon's budget rules or another tool.
  if (i.source === "outside") return { who: "Outside Bid Bison (Amazon console or another tool)", byYou: false };
  if (i.source === "autopilot") {
    return { who: i.source_name ? `Autopilot (${i.source_name})` : "Autopilot", byYou: false };
  }
  const what: Record<string, string> = {
    rule: i.source_name ? `rule "${i.source_name}"` : "",
    harvest: i.source_name ? `keyword finder "${i.source_name}"` : "keyword finder",
    stock_guard: "stock saver",
    dayparting: "time schedule",
    max_bid: "your account limit",
  };
  const detail = what[i.source] ?? "";
  return { who: detail ? `Bid Bison (${detail})` : "Bid Bison", byYou: false };
}

export function describe(i: HistoryItem, currency: string): Described {
  const { who, byYou } = whoDidIt(i);
  const thing = thingName(i);
  const base = { who, byYou };
  const oldN = Number(i.old_value);
  const newN = Number(i.new_value);

  if (i.field === "bid" || i.field === "budget") {
    const what = i.field === "bid"
      ? (i.entity_type === "ad_group" ? `Default bid for ${thing}` : `Bid for ${thing}`)
      : `Daily budget for ${thing}`;
    const up = Number.isFinite(oldN) && Number.isFinite(newN) ? newN > oldN : true;
    return {
      ...base,
      kind: up ? "up" : "down",
      title: i.old_value == null ? `${what} was set` : `${what} went ${up ? "up" : "down"}`,
      fromTo: { from: i.old_value == null ? "?" : money(i.old_value, currency), to: money(i.new_value, currency) },
    };
  }

  if (i.field === "placement_top" || i.field === "placement_rest" || i.field === "placement_product") {
    const where = { placement_top: "Top of search", placement_rest: "Rest of search", placement_product: "Product pages" }[i.field];
    const pct = (v: string | null) => (v == null || !Number.isFinite(Number(v)) ? "?" : `${Math.round(Number(v))}%`);
    const up = Number.isFinite(oldN) && Number.isFinite(newN) ? newN > oldN : true;
    return {
      ...base,
      kind: up ? "up" : "down",
      title: `${where} placement for ${thing} went ${up ? "up" : "down"}`,
      fromTo: { from: pct(i.old_value), to: pct(i.new_value) },
    };
  }

  if (i.field === "reach") {
    const name = (v: string | null) => (v === "limit" ? "Limited to Amazon" : v === "increase" ? "On and off Amazon" : "?");
    return {
      ...base,
      kind: "other",
      title: i.new_value === "limit" ? `${capital(thing)} was limited to Amazon` : `${capital(thing)} now also shows off Amazon`,
      fromTo: { from: name(i.old_value), to: name(i.new_value) },
    };
  }

  if (i.field === "state") {
    const to = String(i.new_value ?? "").toUpperCase();
    if (to === "PAUSED") return { ...base, kind: "paused", title: `${capital(thing)} was paused`, fromTo: null };
    if (to === "ARCHIVED") return { ...base, kind: "removed", title: `${capital(thing)} was removed`, fromTo: null };
    return { ...base, kind: "on", title: `${capital(thing)} was turned on`, fromTo: null };
  }

  if (i.field === "created") {
    if (i.entity_type.startsWith("negative")) {
      // Autopilot moved a SELLING term: added to a manual campaign, blocked in this automatic one.
      if (i.effect?.moved_to) {
        return { ...base, kind: "blocked", title: `${capital(thing)} was moved to a manual campaign, so it is blocked in this automatic campaign`, fromTo: null };
      }
      return { ...base, kind: "blocked", title: `${capital(thing)} was blocked, your ads won't show for it`, fromTo: null };
    }
    const bid = i.new_value != null ? ` at ${money(i.new_value, currency)}` : "";
    const title = i.entity_type === "target"
      ? `New ${thing} added${bid}`
      : `New keyword ${q(i.entity_label)} added${bid}`;
    return { ...base, kind: "added", title, fromTo: null };
  }

  if (i.field === "removed") {
    if (i.entity_type.startsWith("negative")) {
      return { ...base, kind: "removed", title: `${capital(thing)} is no longer blocked`, fromTo: null };
    }
    return { ...base, kind: "removed", title: `${capital(thing)} was removed`, fromTo: null };
  }

  if (i.field === "name") {
    return {
      ...base, kind: "other",
      title: `Campaign renamed from ${q(i.old_value)} to ${q(i.new_value)}`,
      fromTo: null,
    };
  }

  if (i.field === "campaign_removed") {
    return {
      ...base, kind: "schedule",
      title: `Campaign ${q(i.campaign_name)} taken out of "${i.old_value ?? "?"}", only "${i.new_value ?? "?"}" runs it now`,
      fromTo: null,
    };
  }

  if (i.field === "strategy") {
    return {
      ...base, kind: "schedule",
      title: `Strategy changed from "${i.old_value ?? "?"}" to "${i.new_value ?? "?"}"`,
      fromTo: null,
    };
  }

  if (i.field === "schedule") {
    const words: Record<string, string> = { created: "was made", on: "was turned on", off: "was turned off", deleted: "was deleted" };
    return { ...base, kind: "schedule", title: `${capital(thing)} ${words[String(i.new_value)] ?? "was changed"}`, fromTo: null };
  }

  return { ...base, kind: "other", title: `${capital(thing)} was changed`, fromTo: null };
}

/** The one question the Undo dialog asks. */
export function undoQuestion(i: HistoryItem, currency: string): { question: string; warning: string | null } {
  if (i.field === "strategy") {
    return {
      question: `Switch back to "${i.old_value}"?`,
      warning: "Your campaigns stay the same. Bids follow it from the next run.",
    };
  }
  if (i.field === "bid") return { question: `Put the bid back to ${money(i.old_value, currency)}?`, warning: null };
  if (i.field === "budget") return { question: `Put the daily budget back to ${money(i.old_value, currency)}?`, warning: null };
  if (i.field === "name") return { question: `Rename it back to ${q(i.old_value)}?`, warning: null };
  if (i.field === "state") {
    return String(i.old_value).toUpperCase() === "PAUSED"
      ? { question: `Pause ${thingName(i)} again?`, warning: null }
      : { question: `Turn ${thingName(i)} back on?`, warning: null };
  }
  if (i.field === "created" && i.entity_type.startsWith("negative")) {
    return {
      question: `Stop blocking ${thingName(i)}?`,
      warning: "Amazon deletes it for good. You can block it again later if you need to.",
    };
  }
  if (i.field === "created") {
    return { question: `Pause ${thingName(i)}?`, warning: "It stays in your campaign but stops running and spending." };
  }
  return { question: "Undo this change?", warning: null };
}

/** "Today", "Yesterday", or "Mon, Oct 6" — the day headings. */
export function dayHeading(unixSeconds: number, now: Date = new Date()): string {
  const d = new Date(unixSeconds * 1000);
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((startOf(now) - startOf(d)) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, {
    weekday: "short", month: "short", day: "numeric",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

/** The History page's `?day=` value: the seller's own calendar day of a unix time. */
export function localDay(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * A link to the History page showing Bid Bison's changes (`who=auto`) on the day of `at`, for
 * the Autopilot and AI timelines ("Blocked 3 search terms" -> those rows). Uses the page's own
 * URL params (`who`, `day`), never its list query.
 */
export function historyDayLink(unixSeconds: number, who: "auto" | "autopilot" = "auto"): string {
  return `/history?who=${who}&day=${localDay(unixSeconds)}`;
}

/** Reads `?day=YYYY-MM-DD` back; null when missing or not a real date. Pure. */
export function dayParam(search: string): string | null {
  const v = new URLSearchParams(search).get("day");
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(y!, m! - 1, d!);
  return dt.getFullYear() === y && dt.getMonth() === m! - 1 && dt.getDate() === d ? v : null;
}
