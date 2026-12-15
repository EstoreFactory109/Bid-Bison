/**
 * ai-check.util.ts — the rules the AI's 48-hour check uses to decide whether to touch a
 * keyword or leave it alone. Pure functions, no database, so every rule is testable.
 *
 * THE IDEA. A bid change takes days to show its effect: Amazon reports lag a day or two and
 * a click's sale keeps landing for up to 14 days. A bid engine that looks again tomorrow and
 * changes the bid again is reacting to noise, not to its own last move. So for every keyword
 * the AI changed before, the next check does one of three things:
 *
 *   MEASURING — too early to judge (fewer than MATURE_MIN_DAYS days or MATURE_MIN_CLICKS
 *               clicks since the change). Hands off.
 *   KEPT      — the change worked (ACoS moved the right way and sales did not fall by more
 *               than SALES_DROP_LIMIT). Hands off, for up to KEEP_MAX_DAYS after the change,
 *               after which the normal rules may take the next step.
 *   ACT       — the change did nothing or made things worse. The normal rules run.
 *
 * Every number the seller sees comes out of these functions' inputs; nothing is invented.
 */

import { round1 } from './number.util.js';

/** The AI checks each strategy every this many days. */
export const CHECK_EVERY_DAYS = 2;
/** Full days of data after a change before it can be judged. */
export const MATURE_MIN_DAYS = 7;
/** Clicks after a change before it can be judged. */
export const MATURE_MIN_CLICKS = 20;
/** A change that worked is left alone for this many days in total; after that the rules may continue. */
export const KEEP_MAX_DAYS = 14;
/** Days of data compared on each side of a change. */
export const COMPARE_WINDOW_DAYS = 14;
/** Sales per day may fall this much (fraction) and a change still counts as working. */
export const SALES_DROP_LIMIT = 0.10;
/** A raised bid "worked" when sales per day grew at least this much (fraction)... */
export const RAISE_MIN_SALES_GAIN = 0.05;
/** ...and ACoS stayed within this multiple of the target. */
export const RAISE_ACOS_TOLERANCE = 1.10;
/** A raised bid "failed" when ACoS ran past this multiple of the target. */
export const RAISE_ACOS_FAIL = 1.25;
/**
 * A change on a keyword with too little traffic to judge is given up on (counted `flat`, "too
 * few clicks") after this many days, so a keyword is never frozen (ad expert, Nov 2026: 14 was
 * too short for low-traffic keywords).
 */
export const LOW_TRAFFIC_RELEASE_DAYS = 21;
/** Changes older than this are never considered again (must cover LOW_TRAFFIC_RELEASE_DAYS). */
export const LOOKBACK_DAYS = 28;

/**
 * Days at the end of the report window an AI strategy leaves out, per ad type: their sales are
 * still landing (SP reports settle in about 3 days; SB uses a 14-day attribution). Cutting on
 * them cut keywords that were in fact working (ad expert, Nov 2026). The window keeps its length,
 * shifted back; a change's measuring days are counted against the same end, so "7 days of
 * results" means 7 days of settled results. SD lags like SB (ad expert, Nov 2026). Only cut
 * tiers use the lagged window: raise tiers read the latest days (the worker's `aiRaiseTier`).
 */
export const AI_DATA_LAG_DAYS: Readonly<Record<'SP' | 'SB' | 'SD', number>> = { SP: 3, SB: 7, SD: 7 };

export interface WindowStats {
  /** Calendar days the window covers. */
  days: number;
  clicks: number;
  spend: number;
  sales: number;
  orders: number;
}

export type Direction = 'raise' | 'lower';
export type Verdict = 'measuring' | 'worked' | 'flat' | 'worse';

export interface JudgeInput {
  direction: Direction;
  /** Full days with data after the change (the change day itself is excluded). */
  daysSince: number;
  before: WindowStats;
  after: WindowStats;
  /** The strategy's target ACoS as a percentage, when it has one. */
  targetAcos: number | null;
  /**
   * How the OTHER keywords in the same campaign moved over the same days (peerTrend). A whole
   * account can fall or rise (Jack, Nov 2026: untouched keywords -37% sales), and judging a
   * change against its own past alone called that the change's fault. Absent = no adjustment.
   */
  peer?: PeerTrend;
}

export interface PeerTrend {
  /** Their sales per day after / before; null when they had too little to say. */
  salesRatio: number | null;
  /** Their ACoS after / before; null when either side had no sales. */
  acosRatio: number | null;
  /** Their clicks per day after / before (absent on older callers = no adjustment). */
  clicksRatio?: number | null;
  /** Whose trend: the campaign's untouched keywords, or the account's when the campaign had too few. */
  scope?: 'campaign' | 'account';
}

/** Peers need this many clicks on EACH side before their trend is used. */
export const PEER_MIN_CLICKS = 50;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** The campaign's own trend from its untouched keywords. Clamped so one odd week cannot excuse everything. */
export function peerTrend(before: WindowStats, after: WindowStats): PeerTrend {
  if (before.clicks < PEER_MIN_CLICKS || after.clicks < PEER_MIN_CLICKS || before.days <= 0 || after.days <= 0) {
    return { salesRatio: null, acosRatio: null };
  }
  const sb = before.sales / before.days;
  const sa = after.sales / after.days;
  const salesRatio = sb > 0 ? clamp(sa / sb, 0.33, 3) : null;
  const ab = acosOf(before);
  const aa = acosOf(after);
  const acosRatio = ab !== null && aa !== null && ab > 0 ? clamp(aa / ab, 0.5, 2) : null;
  const clicksRatio = clamp((after.clicks / after.days) / (before.clicks / before.days), 0.33, 3);
  return { salesRatio, acosRatio, clicksRatio };
}

/**
 * Judged changes that say nothing either way (Dec 2026, "Made it worse" review): the reason
 * starts with this. Counted with the too-few-clicks verdicts as inconclusive, never in the
 * success rate. INCONCLUSIVE_SQL is the one test for both, in every query that counts verdicts.
 */
export const INCONCLUSIVE_PREFIX = 'Inconclusive:';
export const INCONCLUSIVE_SQL =
  `(verdict = 'flat' AND (reason LIKE 'Only % clicks in %' OR reason LIKE '${INCONCLUSIVE_PREFIX}%'))`;

/**
 * A bid works through traffic. After a raise, clicks per day (against the untouched keywords'
 * trend) under this share of before means traffic went the other way: whatever happened to
 * sales did not come from the raise.
 */
export const RAISE_TRAFFIC_AGAINST = 0.8;
/** Orders are counted, not measured: a shortfall counts only from this many expected orders... */
export const MIN_EXPECTED_ORDERS = 3;
/** ...and only when the orders seen are this many standard deviations under (one-sided 95%). */
export const ORDERS_SHORTFALL_Z = 1.645;

/**
 * Whether `observed` orders are clearly fewer than `expected` (orders arrive like a Poisson
 * count, so its spread is the square root). Jack, 7-13 Dec 2026: 18 of 22 "made it worse"
 * verdicts rested on 1 to 13 orders before against 0 to 2 after, or on clicks that moved
 * against the bid (a 1p raise, clicks 147 -> 29 a fortnight). Those were rolled back as
 * failures, and the rollbacks judged again, so the engine churned on noise.
 */
export function ordersShortfall(expected: number, observed: number): boolean {
  return expected >= MIN_EXPECTED_ORDERS && observed <= expected - ORDERS_SHORTFALL_Z * Math.sqrt(expected);
}

export interface Judgement {
  verdict: Verdict;
  /** One plain-words line, written for the seller. */
  reason: string;
  acosBefore: number | null;
  acosAfter: number | null;
  salesPerDayBefore: number;
  salesPerDayAfter: number;
}

export function acosOf(w: Pick<WindowStats, 'spend' | 'sales'>): number | null {
  return w.sales > 0 ? round1((w.spend / w.sales) * 100) : null;
}

/** ACoS this many times the target or more is "badly unprofitable" for judging a cut. */
export const BADLY_UNPROFITABLE_RATIO = 2;

const perDay = (w: WindowStats): number => (w.days > 0 ? w.sales / w.days : 0);

const pct = (v: number | null): string => (v === null ? 'no sales' : `${v}%`);

/** Judges one earlier bid change from the data on each side of it. */
export function judgeChange(i: JudgeInput): Judgement {
  const acosBefore = acosOf(i.before);
  const acosAfter = acosOf(i.after);
  const spdBefore = perDay(i.before);
  const spdAfter = perDay(i.after);
  const base = { acosBefore, acosAfter, salesPerDayBefore: spdBefore, salesPerDayAfter: spdAfter };

  const lowTraffic = i.after.clicks < MATURE_MIN_CLICKS;
  if (i.daysSince < MATURE_MIN_DAYS || (lowTraffic && i.daysSince < LOW_TRAFFIC_RELEASE_DAYS)) {
    return {
      verdict: 'measuring',
      reason: `Measuring the last change: ${Math.max(0, i.daysSince)} of ${MATURE_MIN_DAYS} days and ` +
        `${i.after.clicks} of ${MATURE_MIN_CLICKS} clicks so far.`,
      ...base,
    };
  }
  if (lowTraffic) {
    return {
      verdict: 'flat',
      reason: `Only ${i.after.clicks} clicks in ${i.daysSince} days since the last change, too few to tell if it helped.`,
      ...base,
    };
  }

  const sr = i.peer?.salesRatio ?? 1;
  const ar = i.peer?.acosRatio ?? 1;
  const peerNote = i.peer?.salesRatio != null
    ? ` (other keywords in the ${i.peer.scope ?? 'campaign'}: sales ${i.peer.salesRatio >= 1 ? '+' : ''}${Math.round((i.peer.salesRatio - 1) * 100)}%)`
    : '';
  const hadBeforeData = i.before.spend > 0 || i.before.sales > 0;
  // Sales are judged against what the campaign's other keywords did over the same days.
  const salesDropped = hadBeforeData && spdBefore > 0 && spdAfter < spdBefore * sr * (1 - SALES_DROP_LIMIT);
  const lostAllOrders = i.before.orders > 0 && i.after.orders === 0;
  const target = i.targetAcos && i.targetAcos > 0 ? i.targetAcos : null;
  // Traffic per day on each side, the after side against the untouched keywords' click trend.
  const cr = i.peer?.clicksRatio ?? 1;
  const cpdBefore = i.before.days > 0 ? i.before.clicks / i.before.days : 0;
  const cpdAfter = i.after.days > 0 ? i.after.clicks / i.after.days : 0;
  const clicksLine = `clicks ${cpdBefore.toFixed(1)} → ${cpdAfter.toFixed(1)} a day`;

  if (i.direction === 'lower') {
    const acosBetter = acosAfter !== null && (acosBefore === null || acosAfter < acosBefore * ar);
    if (acosBetter && !salesDropped && !lostAllOrders) {
      return { verdict: 'worked', reason: `Lowering the bid worked: ACoS ${pct(acosBefore)} → ${pct(acosAfter)} and sales held${peerNote}.`, ...base };
    }
    // A badly unprofitable keyword (ACoS at BADLY_UNPROFITABLE_RATIO x target or more) brought to
    // target: worked, even if sales fell more than 10% (ad expert, Nov 2026).
    if (target !== null && acosBefore !== null && acosAfter !== null &&
        acosBefore >= target * BADLY_UNPROFITABLE_RATIO && acosAfter <= target) {
      return { verdict: 'worked', reason: `Lowering the bid brought a badly unprofitable keyword to target: ACoS ${pct(acosBefore)} → ${pct(acosAfter)}.`, ...base };
    }
    // A keyword that sold nothing before: the cut was about wasted spend, so less spend IS the result.
    const spendPerDay = (w: WindowStats): number => (w.days > 0 ? w.spend / w.days : 0);
    if (i.before.sales <= 0 && i.after.sales <= 0 && spendPerDay(i.before) > 0 &&
        spendPerDay(i.after) < spendPerDay(i.before) * (1 - SALES_DROP_LIMIT)) {
      return {
        verdict: 'worked',
        reason: `Lowering the bid cut wasted spend: ${spendPerDay(i.before).toFixed(2)} → ${spendPerDay(i.after).toFixed(2)} a day with no sales either side.`,
        ...base,
      };
    }
    if (salesDropped || lostAllOrders) {
      // A cut costs sales by costing clicks. Clicks that did not fall mean the sales went for
      // another reason (conversion, stock, price, season), not the bid.
      if (cpdAfter >= cpdBefore * cr) {
        return {
          verdict: 'flat',
          reason: `${INCONCLUSIVE_PREFIX} sales fell but clicks did not (${clicksLine}), so the cut did not cause it.`,
          ...base,
        };
      }
      const expected = i.before.days > 0 ? (i.before.orders / i.before.days) * i.after.days * sr : 0;
      if (!ordersShortfall(expected, i.after.orders)) {
        return {
          verdict: 'flat',
          reason: `${INCONCLUSIVE_PREFIX} ${i.after.orders} orders since the cut against about ${expected.toFixed(1)} expected, too few to say it cost sales.`,
          ...base,
        };
      }
      return {
        verdict: 'worse',
        reason: `Lowering the bid cost sales (${spdBefore.toFixed(2)} → ${spdAfter.toFixed(2)} a day, ACoS ${pct(acosBefore)} → ${pct(acosAfter)})${peerNote}.`,
        ...base,
      };
    }
    return { verdict: 'flat', reason: `Lowering the bid made little difference: ACoS ${pct(acosBefore)} → ${pct(acosAfter)}.`, ...base };
  }

  // raise
  // A raise works by buying more clicks. When clicks fell instead, sales went up or down for
  // another reason: neither "worked" nor "made it worse" can be put on the raise.
  if (cpdBefore > 0 && cpdAfter < cpdBefore * cr * RAISE_TRAFFIC_AGAINST) {
    return {
      verdict: 'flat',
      reason: `${INCONCLUSIVE_PREFIX} clicks fell after the raise (${clicksLine}), so the result came from something else, not the bid.`,
      ...base,
    };
  }
  const gained = spdBefore <= 0 ? spdAfter > 0 : spdAfter >= spdBefore * sr * (1 + RAISE_MIN_SALES_GAIN);
  const acosOk = acosAfter !== null && (target === null || acosAfter <= target * RAISE_ACOS_TOLERANCE);
  if (gained && acosOk) {
    return { verdict: 'worked', reason: `Raising the bid worked: sales up to ${spdAfter.toFixed(2)} a day with ACoS at ${pct(acosAfter)}${peerNote}.`, ...base };
  }
  const overspent = acosAfter === null
    ? i.after.spend > 0
    : target !== null && acosAfter > target * RAISE_ACOS_FAIL;
  if (overspent && !gained) {
    // ACoS past the limit on one or two orders is chance. Worse only when orders are clearly
    // short of what the new clicks should have brought at the old conversion rate, or when
    // there were enough orders to read the ACoS.
    const expected = i.before.clicks > 0 ? (i.before.orders / i.before.clicks) * i.after.clicks : 0;
    if (!ordersShortfall(expected, i.after.orders) && i.after.orders < MIN_EXPECTED_ORDERS) {
      return {
        verdict: 'flat',
        reason: `${INCONCLUSIVE_PREFIX} ${i.after.orders} orders since the raise against about ${expected.toFixed(1)} expected, too few to say it wasted money.`,
        ...base,
      };
    }
    return { verdict: 'worse', reason: `Raising the bid brought spend without enough sales: ACoS ${pct(acosAfter)}${peerNote}.`, ...base };
  }
  return { verdict: 'flat', reason: `Raising the bid made little difference: sales ${spdBefore.toFixed(2)} → ${spdAfter.toFixed(2)} a day.`, ...base };
}

export type EntityPlan =
  | { action: 'free' }
  | { action: 'measuring'; reason: string }
  | { action: 'kept'; reason: string };

/**
 * Whether the engine may touch a keyword that was changed `daysSince` days ago, given the
 * judgement on that change. `free` also covers "judged, and it did not work" — the rules
 * are then allowed to try again.
 */
export function planFor(j: Judgement, daysSinceChange: number): EntityPlan {
  if (j.verdict === 'measuring') return { action: 'measuring', reason: j.reason };
  if (j.verdict === 'worked' && daysSinceChange < KEEP_MAX_DAYS) return { action: 'kept', reason: j.reason };
  return { action: 'free' };
}

/**
 * When the daily rule run starts, as seconds after midnight in the SERVER's local time: the
 * scheduler's cron is "<jitter> 12 * * *" with no timezone, so BullMQ reads it in the
 * server's zone (UTC in production). Used only before a first scheduled check exists; after
 * that the real run's own time (the account's jittered minute) is used.
 */
export const DAILY_RUN_LOCAL_SECONDS = 12 * 3600 + 30 * 60;

const ymdOf = (unixSec: number): string => new Date(unixSec * 1000).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * ONE AI check cycle per account and marketplace: every AI strategy is checked in the same
 * run, every CHECK_EVERY_DAYS days, counted from the last scheduled check. It used to be a
 * cycle per strategy, each anchored on its own last run, so strategies drifted onto
 * alternate days: a "check" ran every day but covered only some campaigns (That Mouse:
 * 699 keywords in 17 of 48 campaigns one day, 219 the next), and every screen showed a
 * different "next check".
 */
export function aiCheckDueToday(lastScheduledCheckAt: number | null, todayYmd: string): boolean {
  if (!lastScheduledCheckAt) return true;
  return daysBetween(ymdOf(lastScheduledCheckAt), todayYmd) >= CHECK_EVERY_DAYS;
}

/**
 * When the next scheduled AI check runs (unix seconds), for every screen that says so: two
 * days after the last scheduled check, at the time of day that check really ran (the run's
 * minute is fixed per account), never in the past. With no check yet: the next daily run at
 * the server's local noon slot. `localMidnight` gives the server's local midnight of a time
 * (injected for the tests).
 */
export function nextAiCheckAt(
  lastScheduledCheckAt: number | null,
  nowSec: number,
  localMidnight: (unixSec: number) => number = (t) => { const d = new Date(t * 1000); d.setHours(0, 0, 0, 0); return Math.floor(d.getTime() / 1000); },
): number {
  if (lastScheduledCheckAt) {
    let at = lastScheduledCheckAt + CHECK_EVERY_DAYS * 86_400;
    while (at <= nowSec) at += 86_400;
    return at;
  }
  const today = localMidnight(nowSec) + DAILY_RUN_LOCAL_SECONDS;
  return today > nowSec ? today : today + 86_400;
}

/** The same 2-day cadence for every AI strategy, in the shape isRuleDueToday reads. */
export function aiScheduleOf(master: Record<string, unknown>): Record<string, unknown> {
  return { ...master, schedule_type: 'custom_schedule', schedule_day: CHECK_EVERY_DAYS, schedule_day_name: 'days' };
}

export interface CheckCounts {
  strategies: number;
  campaigns: number;
  seen: number;
  raised: number;
  lowered: number;
  measuring: number;
  kept: number;
  left_alone: number;
  /** Comparison-group keywords left unchanged on purpose. */
  holdout?: number;
  /** Raises the AI wanted but held back or made smaller (utils/ai-raise.util.ts). */
  raise_held?: number;
  /** Cuts on keywords that still sell, refused for thin evidence or after a cut that cost sales. */
  cut_held?: number;
  /** Earlier changes judged worse and taken back in this check (counted in `raised`/`lowered` too). */
  rolled_back?: number;
  /** Raises stopped (or made smaller) at the seller's own lower bid (utils/ai-raise.util.ts). */
  manual_cap?: number;
  /** Keywords with no orders cut for spending more than an order may cost (counted in `lowered` too). */
  waste_cut?: number;
  /** Keywords a person changed in the last MANUAL_CHANGE_HOLD_DAYS, left alone (utils/ai-raise.util.ts). */
  manual_protected?: number;
  /** Keywords the seller locked (ai_keyword_locks), left alone. */
  locked?: number;
  /** Changes worked out but not made: Amazon refused them, or a limit kept the bid where it was. */
  not_applied?: number;
  /** Changes held back, each with a reason row in the report. */
  held?: number;
  /** Spend and no sale yet, not acted on; each with a reason row in the report. */
  watching?: number;
  /** SP campaigns whose Top of Search boost the AI raised / lowered this check (placement tuner). */
  placement_raised?: number;
  placement_lowered?: number;
  /** Learning period (watch-only) end, unix seconds, while it lasts; and changes it held back. */
  watch_until?: number | null;
  watch_held?: number;
  judged_worked: number;
  judged_flat: number;
  judged_worse: number;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * The one-sentence summary of a check. Built only from the counts, so it cannot claim more
 * than happened. A check that changed nothing says why — that is the sentence sellers trust.
 */
/** "Top of Search boost raised on 2 campaigns, lowered on 1", or null when the AI moved none. */
export function placementLine(c: Pick<CheckCounts, 'placement_raised' | 'placement_lowered'>): string | null {
  const up = c.placement_raised ?? 0, down = c.placement_lowered ?? 0;
  if (!up && !down) return null;
  const bits: string[] = [];
  if (up) bits.push(`raised on ${plural(up, 'campaign')}`);
  if (down) bits.push(`lowered on ${plural(down, 'campaign')}`);
  return `Top of Search boost ${bits.join(', ')} (bids in ${up + down === 1 ? 'that campaign wait' : 'those campaigns wait'} for the next check)`;
}

/**
 * The headline names the same groups as the report's boxes and tabs (partitionCheck), in the
 * same order, so its numbers add up to "AI checked N keywords". Sub-counts (rollbacks, waste
 * cuts, raises vs cuts held) are written inside the group they belong to, never as a group.
 */
export function headlineFor(c: CheckCounts): string {
  const placements = placementLine(c);
  if (c.seen === 0) {
    return placements ? `AI checked your strategies: ${placements}.` : 'AI checked your strategies; there were no active keywords to look at yet.';
  }
  const n = (v: number): string => v.toLocaleString('en-US');
  const changed = c.raised + c.lowered;
  const parts: string[] = [];
  if (c.left_alone > 0) parts.push(`${n(c.left_alone)} already fine and left alone`);
  if (changed > 0) {
    const of: string[] = [[c.raised ? `${n(c.raised)} raised` : '', c.lowered ? `${n(c.lowered)} lowered` : ''].filter(Boolean).join(', ')];
    const rb = c.rolled_back ?? 0;
    if (rb > 0) of.push(`${n(rb)} taking back an earlier change that did not pay off`);
    if ((c.waste_cut ?? 0) > 0) of.push(`${plural(c.waste_cut!, 'keyword')} with no sale cut for spending more than an order may cost`);
    parts.push(`${plural(changed, 'bid')} adjusted (${of.join('; ')})`);
  }
  const held = c.held ?? 0;
  if (held > 0) {
    const of: string[] = [];
    if ((c.raise_held ?? 0) > 0) of.push(plural(c.raise_held!, 'raise'));
    if ((c.cut_held ?? 0) > 0) of.push(plural(c.cut_held!, 'cut'));
    parts.push(`${plural(held, 'change')} held back${of.length ? ` (${of.join(', ')})` : ''}`);
  }
  if ((c.watching ?? 0) > 0) parts.push(`${n(c.watching!)} with spend and no sale yet, watched`);
  if (c.kept > 0) parts.push(`${n(c.kept)} kept because the last change worked`);
  if (c.measuring > 0) parts.push(`${n(c.measuring)} still being measured`);
  const mine = c.manual_protected ?? 0, locked = c.locked ?? 0;
  if (mine > 0) parts.push(`${plural(mine, 'keyword')} left alone because you changed ${mine === 1 ? 'its bid' : 'their bids'} in the last 14 days`);
  if (locked > 0) parts.push(`${plural(locked, 'keyword')} you locked, left alone`);
  if ((c.holdout ?? 0) > 0) parts.push(`${n(c.holdout!)} held back unchanged as a comparison group`);
  if ((c.not_applied ?? 0) > 0) parts.push(`${plural(c.not_applied!, 'change')} that did not go through (Amazon refused it or a limit kept the bid)`);
  if (placements) parts.push(placements);
  let line = `AI checked ${plural(c.seen, 'keyword')}: ${parts.join('; ')}.`;
  if (c.watch_until) {
    const until = new Date(c.watch_until * 1000).toISOString().slice(0, 10);
    line = `Learning period until ${until}: the AI is watching first and only cuts keywords losing money badly` +
      `${(c.watch_held ?? 0) > 0 ? `; ${plural(c.watch_held!, 'change')} it would have made ${c.watch_held === 1 ? 'is' : 'are'} listed under Held back` : ''}. ${line}`;
  }
  const judged = c.judged_worked + c.judged_flat + c.judged_worse;
  if (judged > 0) {
    line += ` Of ${plural(judged, 'earlier change')} with results in, ${c.judged_worked} worked.`;
  }
  return line;
}

/** Report data older than this many days means the AI has nothing current to judge. */
export const DATA_STALE_DAYS = 3;

/** Why nothing could be checked, when the cause is not the keywords themselves. */
export interface CheckContext {
  /** Newest SP/SB/SD report day for the marketplace (YYYY-MM-DD), null when there is none. */
  dataThrough: string | null;
  today: string;
  /** Active AI strategies that hold no rules at all (they change nothing). */
  emptyStrategies: number;
}

/** True when the report data is missing or more than DATA_STALE_DAYS old. Pure. */
export function dataIsStale(c: Pick<CheckContext, 'dataThrough' | 'today'>): boolean {
  if (!c.dataThrough) return true;
  return daysBetween(c.dataThrough, c.today) > DATA_STALE_DAYS;
}

/**
 * The check's headline, saying plainly when nothing could be checked because the Amazon data
 * stopped arriving or a strategy is empty. "No active keywords to look at yet" used to be shown
 * for accounts whose reports had stopped weeks before (audit, Nov 2026). Pure, for the tests.
 */
export function headlineWithContext(c: CheckCounts, ctx: CheckContext | null): string {
  if (ctx && c.seen === 0) {
    if (dataIsStale(ctx)) {
      return ctx.dataThrough
        ? `AI could not check your keywords: no new Amazon report data since ${ctx.dataThrough}. Check the Amazon connection in Settings.`
        : 'AI could not check your keywords: no Amazon advertising report data has arrived for this marketplace. Check the Amazon connection in Settings.';
    }
    if (ctx.emptyStrategies > 0) {
      return `AI could not check your keywords: ${plural(ctx.emptyStrategies, 'AI strategy', 'AI strategies')} ${ctx.emptyStrategies === 1 ? 'has' : 'have'} no rules inside, so nothing is changed. Apply ${ctx.emptyStrategies === 1 ? 'it' : 'them'} again on AI Strategies.`;
    }
  }
  return headlineFor(c);
}

/** Verdicts needed before a success rate is shown: one lucky result must not read as "100%". */
export const MIN_VERDICTS_FOR_RATE = 5;

/** The share of judged changes that worked; `rate` stays null until there are enough to mean something. */
export function successRate(o: { worked: number; flat: number; worse: number }): { total: number; rate: number | null } {
  const total = o.worked + o.flat + o.worse;
  return { total, rate: total >= MIN_VERDICTS_FOR_RATE ? Math.round((o.worked / total) * 100) : null };
}

/**
 * The groups of one AI check, one per keyword. A keyword can meet several reasons in one check
 * (two strategies on the same campaign: measuring for one, raised by the other; a raise held in
 * one tier and a cut held in the next), so each keyword lands in exactly ONE group, the first of
 * this order that applies. The groups then add up to the number checked.
 */
export const CHECK_BUCKET_ORDER = [
  'raised', 'lowered', 'kept', 'measuring', 'yours', 'holdout', 'held', 'watching', 'not_applied', 'on_track',
] as const;
export type CheckBucketKey = typeof CHECK_BUCKET_ORDER[number];

export interface CheckBuckets {
  /** Keywords checked = the sum of every group below (other included). */
  total: number;
  on_track: number;
  raised: number;
  lowered: number;
  /** A change the AI wanted and held back, with a reason row each. */
  held: number;
  /** Spend and no sale yet, not acted on. */
  watching: number;
  kept: number;
  measuring: number;
  /** The seller changed the bid in the last 14 days, or locked the keyword. */
  yours: number;
  /** Comparison group: never changed on purpose. */
  holdout: number;
  /** A change was worked out but did not go through (Amazon refused it, or a limit kept the bid). */
  not_applied: number;
  /** Older checks only: keywords the check did not put in a group (0 on every new check). */
  other: number;
  /** Inside `held`: raises and cuts (null on older checks, which did not record the split). */
  held_raises: number | null;
  held_cuts: number | null;
  /** Inside `yours`: changed by the seller, locked by the seller. */
  yours_changed: number;
  yours_locked: number;
}

export interface CheckPartitionInput {
  seen: Iterable<string>;
  raised: Iterable<string>;
  lowered: Iterable<string>;
  kept: Iterable<string>;
  measuring: Iterable<string>;
  /** A person changed the bid in the last 14 days (skipped). */
  manualProtected: Iterable<string>;
  /** Every locked keyword of the marketplace; only the checked ones count. */
  locked: Iterable<string>;
  holdout: Iterable<string>;
  /** Held-back notes: the direction of the change that was held. */
  held: Map<string, 'raise' | 'cut'>;
  watching: Iterable<string>;
  /** Changes worked out but not made: refused by Amazon, or held with no reason row. */
  notApplied: Iterable<string>;
}

/** Puts every keyword of a check in exactly one group (CHECK_BUCKET_ORDER). Pure. */
export function partitionCheck(s: CheckPartitionInput): { buckets: CheckBuckets; bucketOf: Map<string, CheckBucketKey> } {
  const seen = new Set(s.seen);
  const bucketOf = new Map<string, CheckBucketKey>();
  const put = (ids: Iterable<string>, key: CheckBucketKey): void => {
    for (const id of ids) if (id && !bucketOf.has(id)) bucketOf.set(id, key);
  };
  const manual = new Set(s.manualProtected);
  const lockedSeen = [...s.locked].filter((id) => seen.has(id) && !manual.has(id));
  put(s.raised, 'raised');
  put(s.lowered, 'lowered');
  put(s.kept, 'kept');
  put(s.measuring, 'measuring');
  put(manual, 'yours');
  put(lockedSeen, 'yours');
  put(s.holdout, 'holdout');
  put(s.held.keys(), 'held');
  put(s.watching, 'watching');
  put(s.notApplied, 'not_applied');
  put(seen, 'on_track');

  const b: CheckBuckets = {
    total: bucketOf.size, on_track: 0, raised: 0, lowered: 0, held: 0, watching: 0, kept: 0, measuring: 0,
    yours: 0, holdout: 0, not_applied: 0, other: 0, held_raises: 0, held_cuts: 0, yours_changed: 0, yours_locked: 0,
  };
  for (const [id, key] of bucketOf) {
    b[key]++;
    if (key === 'held') { if (s.held.get(id) === 'raise') b.held_raises!++; else b.held_cuts!++; }
    if (key === 'yours') { if (manual.has(id)) b.yours_changed++; else b.yours_locked++; }
  }
  return { buckets: b, bucketOf };
}

/** The groups as headline / report counts (CheckCounts fields). Pure. */
export function countsOfBuckets(b: CheckBuckets): Pick<CheckCounts,
  'seen' | 'raised' | 'lowered' | 'measuring' | 'kept' | 'left_alone' | 'holdout' | 'held' | 'watching' |
  'raise_held' | 'cut_held' | 'manual_protected' | 'locked' | 'not_applied'> {
  return {
    seen: b.total, raised: b.raised, lowered: b.lowered, measuring: b.measuring, kept: b.kept, left_alone: b.on_track,
    holdout: b.holdout, held: b.held, watching: b.watching, raise_held: b.held_raises ?? 0, cut_held: b.held_cuts ?? 0,
    manual_protected: b.yours_changed, locked: b.yours_locked, not_applied: b.not_applied,
  };
}

/** Per-keyword groups an older check's bid_decisions rows give (one row group per keyword, CHECK_BUCKET_ORDER). */
export interface LegacyRowBuckets { raised: number; lowered: number; kept: number; measuring: number; held: number }

/**
 * SQL: one group per keyword of a check from its bid_decisions rows, in CHECK_BUCKET_ORDER, for
 * checks stored before `ai_check_runs.buckets` existed. `watching` rows are capped per check, so
 * that count comes from the run row instead. Placeholder: check_id.
 */
export const LEGACY_ROW_BUCKETS_SQL = `
  SELECT bucket, COUNT(*) AS n FROM (
    SELECT entity_id,
           CASE WHEN SUM(action = 'raise') > 0 THEN 'raised'
                WHEN SUM(action = 'lower') > 0 THEN 'lowered'
                WHEN SUM(action = 'kept') > 0 THEN 'kept'
                WHEN SUM(action = 'measuring') > 0 THEN 'measuring'
                WHEN SUM(action = 'holdout') > 0 THEN 'holdout'
                WHEN SUM(action = 'held') > 0 THEN 'held'
                WHEN SUM(action = 'not_applied') > 0 THEN 'not_applied'
                ELSE 'watching' END AS bucket
      FROM bid_decisions WHERE check_id = ? GROUP BY entity_id
  ) x GROUP BY bucket`;

/** "345 keywords left alone because you changed..." in an older check's headline (its only record of it). */
const LEGACY_MANUAL_RE = /([\d,]+) keywords? left alone because you changed/;

/**
 * The groups of a stored check. New checks carry them (`buckets` JSON); older ones are rebuilt
 * from their columns, with `rows` (LEGACY_ROW_BUCKETS_SQL) taking out keywords counted in two
 * groups, the seller-changed keywords taken out of "on track" (they were counted there), and
 * whatever is left of `seen` shown as `other`. Pure.
 */
export function bucketsOfRun(r: Record<string, unknown>, rows?: LegacyRowBuckets | null): CheckBuckets {
  const raw = r['buckets'];
  if (raw) {
    try {
      const v = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Partial<CheckBuckets>;
      if (v && typeof v === 'object' && Number.isFinite(Number(v.total))) {
        const num = (k: keyof CheckBuckets): number => Number(v[k]) || 0;
        return {
          total: num('total'), on_track: num('on_track'), raised: num('raised'), lowered: num('lowered'), held: num('held'),
          watching: num('watching'), kept: num('kept'), measuring: num('measuring'), yours: num('yours'),
          holdout: num('holdout'), not_applied: num('not_applied'), other: num('other'),
          held_raises: v.held_raises == null ? null : num('held_raises'), held_cuts: v.held_cuts == null ? null : num('held_cuts'),
          yours_changed: num('yours_changed'), yours_locked: num('yours_locked'),
        };
      }
    } catch { /* fall through to the columns */ }
  }
  const n = (k: string): number => Number(r[k]) || 0;
  const m = LEGACY_MANUAL_RE.exec(String(r['headline'] ?? ''));
  const yours = Math.min(m ? Number(m[1]!.replace(/,/g, '')) || 0 : 0, n('left_alone'));
  const b: CheckBuckets = {
    total: 0, on_track: n('left_alone') - yours,
    raised: rows ? rows.raised : n('raised'), lowered: rows ? rows.lowered : n('lowered'),
    held: rows ? rows.held : n('held'), watching: n('watching'),
    kept: rows ? rows.kept : n('kept'), measuring: rows ? rows.measuring : n('measuring'),
    yours, holdout: n('holdout'), not_applied: 0, other: 0,
    held_raises: null, held_cuts: null, yours_changed: yours, yours_locked: 0,
  };
  const sum = b.on_track + b.raised + b.lowered + b.held + b.watching + b.kept + b.measuring + b.yours + b.holdout;
  b.other = Math.max(0, n('seen') - sum);
  b.total = sum + b.other;
  return b;
}

/** One timeline line for a finished check. */
export function checkLine(c: { n: number; seen: number; raised: number; lowered: number; measuring: number; kept: number; left_alone: number }): string {
  const changed = c.raised + c.lowered;
  const bits = [`${plural(c.seen, 'keyword')} checked`];
  if (changed) bits.push(`${c.raised.toLocaleString('en-US')} raised, ${c.lowered.toLocaleString('en-US')} lowered`);
  if (c.left_alone) bits.push(`${c.left_alone.toLocaleString('en-US')} left alone`);
  if (c.kept) bits.push(`${c.kept.toLocaleString('en-US')} kept`);
  if (c.measuring) bits.push(`${c.measuring.toLocaleString('en-US')} measuring`);
  return `Check #${c.n} · ${bits.join(' · ')}`;
}

/** One timeline line for a day on which results for earlier changes came in. */
export function resultsLine(o: { worked: number; flat: number; worse: number }): string {
  const total = o.worked + o.flat + o.worse;
  let line = `Results are in for ${plural(total, 'earlier change')}: ${o.worked} worked`;
  if (o.flat) line += `, ${o.flat} made little difference`;
  if (o.worse) line += `, ${o.worse} did not help and will be tried again`;
  return `${line}.`;
}
