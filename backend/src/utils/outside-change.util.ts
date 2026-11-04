/**
 * Changes made on Amazon outside Bid Bison (the Amazon console, Amazon's own budget rules,
 * another tool): found by comparing the live value a sync reads with the value Bid Bison last
 * confirmed, minus the changes Bid Bison itself made since. Pure, for the tests.
 *
 * "Last confirmed" must come from Amazon, never from a report: a bid is compared only once a
 * previous bid-sync confirmed it (`all_targeting_list.bid_synced_at`), placements once a
 * campaign-sync read them (`placements_synced_at`). A first sync only sets the baseline.
 *
 * Bid Bison's own changes are its History rows (`change_events`, any source but `outside`):
 * rules, AI strategies, Autopilot, B Mate, undo, max-bid lowering all write there. Day-parting's
 * hourly moves are not in History but keep the stored bid current, so they never show as a
 * difference; its campaigns are also kept out of Amazon's timed history (see outsideRows).
 */

export type OutsideField = 'bid' | 'budget' | 'placement_top' | 'placement_rest' | 'placement_product';

export interface Observed {
  entity_type: 'keyword' | 'target' | 'campaign';
  entity_id: string;
  field: OutsideField;
  /** What Amazon shows now. */
  live: number;
  /** What Bid Bison last confirmed (null = never confirmed: not compared). */
  stored: number | null;
  /** When it was confirmed (unix seconds; null = never). */
  confirmed_at: number | null;
  ad_type: 'SP' | 'SB' | 'SD';
  campaign_id: string | null;
  campaign_name: string | null;
  ad_group_id?: string | null;
  ad_group_name?: string | null;
  label?: string | null;
  match_type?: string | null;
}

/** One of Bid Bison's own changes (a `change_events` row). */
export interface OurChange { entity_id: string; field: string; new_value: number | null; created_at: number }

/** An Amazon change-history event (POST /history), as Amazon returns it. */
export interface AmazonEvent {
  entityType: string;
  entityId: string;
  changeType: string;
  previousValue?: string | null;
  newValue?: string | null;
  /** Milliseconds. */
  timestamp: number;
}

export interface OutsideRow {
  observed: Observed;
  /** When it happened (unix seconds): Amazon's time when `timed`, otherwise when it was found. */
  at: number;
  old_value: number | null;
  new_value: number;
  /** True when the time and old value are Amazon's own record of the change. */
  timed: boolean;
}

/** Percent points for placements, cents for money: smaller differences are rounding. */
export const tolerance = (f: OutsideField): number => (f.startsWith('placement') ? 0.5 : 0.005);

/** Our own changes count from this long before the value was last confirmed. */
export const OURS_LOOKBACK_SECONDS = 3 * 86_400;
/** An Amazon event within this long of one of our own changes to the same value is ours. */
export const OURS_MATCH_SECONDS = 15 * 60;

/** Values that moved since Bid Bison last confirmed them. */
export function drifted(rows: Observed[]): Observed[] {
  return rows.filter((o) => o.stored != null && o.confirmed_at != null && Number.isFinite(o.live)
    && Math.abs(o.live - o.stored) > tolerance(o.field));
}

const sameValue = (f: OutsideField, a: number | null | undefined, b: number | null | undefined): boolean =>
  a != null && b != null && Math.abs(a - b) <= tolerance(f);

/** True when Bid Bison itself set the value Amazon shows now. */
export function explainedByUs(o: Observed, ours: OurChange[]): boolean {
  const since = (o.confirmed_at ?? 0) - OURS_LOOKBACK_SECONDS;
  return ours.some((c) => c.entity_id === o.entity_id && c.field === o.field && c.created_at >= since && sameValue(o.field, c.new_value, o.live));
}

/** The field an Amazon history event is about, or null for ones not watched here. */
export function fieldOfEvent(e: Pick<AmazonEvent, 'entityType' | 'changeType'>): OutsideField | null {
  const t = String(e.entityType).toUpperCase();
  const c = String(e.changeType).toUpperCase();
  if (c === 'BID_AMOUNT' && (t === 'KEYWORD' || t === 'PRODUCT_TARGETING')) return 'bid';
  if (c === 'BUDGET_AMOUNT' && t === 'CAMPAIGN') return 'budget';
  return null;
}

const num = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * The outside changes behind one drifted value.
 *
 * With Amazon's history (`events`, the account's events since `sinceSec`): every change to this
 * thing that Bid Bison did not make, each at Amazon's time with Amazon's old and new value. A
 * campaign under day-parting gets no timed rows (its hourly moves are in Amazon's history but
 * not in Bid Bison's), nor does a value Amazon's history does not explain.
 *
 * Otherwise one row: from Bid Bison's last value (its own newest change, else the confirmed
 * one) to the live value, at `nowSec` (when it was found).
 */
export function outsideRows(
  o: Observed,
  events: AmazonEvent[] | null,
  ours: OurChange[],
  sinceSec: number,
  nowSec: number,
  dayparted = false,
): OutsideRow[] {
  if (events && !dayparted) {
    const mine = events
      .filter((e) => String(e.entityId) === o.entity_id && fieldOfEvent(e) === o.field && e.timestamp / 1000 >= sinceSec)
      .sort((a, b) => a.timestamp - b.timestamp);
    const outside = mine.filter((e) => !ours.some((c) =>
      c.entity_id === o.entity_id && c.field === o.field && sameValue(o.field, c.new_value, num(e.newValue))
      && Math.abs(c.created_at - e.timestamp / 1000) <= OURS_MATCH_SECONDS));
    // Amazon's chain must end at the live value, or it is not the whole story: fall back.
    const last = mine[mine.length - 1];
    if (outside.length && last && sameValue(o.field, num(last.newValue), o.live)) {
      return outside
        .filter((e) => num(e.newValue) != null)
        .map((e) => ({ observed: o, at: Math.floor(e.timestamp / 1000), old_value: num(e.previousValue), new_value: num(e.newValue)!, timed: true }));
    }
  }
  const since = (o.confirmed_at ?? 0) - OURS_LOOKBACK_SECONDS;
  const lastOurs = ours
    .filter((c) => c.entity_id === o.entity_id && c.field === o.field && c.created_at >= since && c.new_value != null)
    .sort((a, b) => b.created_at - a.created_at)[0];
  return [{ observed: o, at: nowSec, old_value: lastOurs ? lastOurs.new_value : o.stored, new_value: o.live, timed: false }];
}

export interface AccountLimits {
  /** Max bid per ad type (account_max_bids.max_bid). */
  max_bid: { SP: number | null; SB: number | null; SD: number | null };
  /** Highest placement increase allowed, percent (Sponsored Products). */
  max_placement_pct: number | null;
  /** Highest daily campaign budget per ad type. */
  max_daily_budget: { SP: number | null; SB: number | null; SD: number | null };
  /** Bring values above a limit back down to it (after every sync). */
  lower_existing: boolean;
}

/** The limit a value is over, or null. vCPM bids are never compared with a CPC max. */
export function limitBroken(
  field: OutsideField, adType: 'SP' | 'SB' | 'SD', value: number, limits: AccountLimits, vcpm = false,
): number | null {
  const cap = field === 'bid' ? (vcpm ? null : limits.max_bid[adType])
    : field === 'budget' ? limits.max_daily_budget[adType]
      : adType === 'SP' ? limits.max_placement_pct : null;
  return cap != null && value > cap + tolerance(field) ? cap : null;
}

/** Placement percentages from an SP v3 campaign's `dynamicBidding`; absent means 0%. */
export function placementsOf(dynamicBidding: unknown): { top: number; rest: number; product: number } | null {
  if (!dynamicBidding || typeof dynamicBidding !== 'object') return null;
  const list = (dynamicBidding as { placementBidding?: Array<{ placement?: string; percentage?: number }> }).placementBidding ?? [];
  const pct = (name: string) => Number(list.find((p) => String(p.placement).toUpperCase() === name)?.percentage ?? 0);
  return { top: pct('PLACEMENT_TOP'), rest: pct('PLACEMENT_REST_OF_SEARCH'), product: pct('PLACEMENT_PRODUCT_PAGE') };
}

/** The History field for an Amazon placement name (PLACEMENT_TOP...). */
export function placementField(predicate: string): OutsideField | null {
  const p = String(predicate).toUpperCase();
  return p === 'PLACEMENT_TOP' ? 'placement_top' : p === 'PLACEMENT_REST_OF_SEARCH' ? 'placement_rest' : p === 'PLACEMENT_PRODUCT_PAGE' ? 'placement_product' : null;
}

/** The Amazon placement name for a History field (for putting a placement back). */
export const PLACEMENT_PREDICATE: Record<string, string> = {
  placement_top: 'PLACEMENT_TOP', placement_rest: 'PLACEMENT_REST_OF_SEARCH', placement_product: 'PLACEMENT_PRODUCT_PAGE',
};
