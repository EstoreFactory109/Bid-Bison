/**
 * inventory-guard.util.ts
 *
 * The arithmetic and the state machine behind the inventory guard: pause a
 * product's ads when it is about to run out of stock, re-enable them when it is
 * restocked. Kept free of SQL, Amazon calls and logging so the part that decides
 * whether a seller's ads go dark is unit-testable on its own.
 *
 * The measure is DAYS OF COVER, not a unit count: 20 units is a week for one
 * product and an afternoon for another.
 *
 *     days of cover = current stock ÷ average units sold per day
 *
 * The average is the delicate half. Two rules shape it:
 *
 *   1. Never judge on one day. A single spike or a single slow day would swing
 *      the number hard, so it is averaged over a lookback window (14 days by
 *      default, set by the caller from the rule's own time_periods).
 *
 *   2. A zero-sale day is only thrown away when something EXPLAINS the zero —
 *      the product was out of stock, or this guard already had its ads paused.
 *      Those days measure unavailability, not demand, and counting them would
 *      make a fast seller look slow and delay the next pause. An unexplained
 *      zero-sale day is real demand data and is kept. A genuine spike (the 45 in
 *      an 8-10/day series) is also kept: it is a real sale that really consumed
 *      real stock.
 *
 * Anti-jitter lives in `decideGuardAction`, not here. The seller sets TWO levels
 * — one to pause at, a higher one to resume at — and pausing additionally waits
 * for PAUSE_STREAK_DAYS consecutive matches, while resuming happens on the first
 * run that qualifies. The asymmetry is deliberate: being slow to switch ads off
 * costs a little wasted spend, being slow to switch them back on costs sales.
 */

import { round2 } from './number.util.js';

/** Consecutive days below the threshold required before ads are paused. */
export const PAUSE_STREAK_DAYS = 2;

/** Fewest usable sales days needed before a days-of-cover figure is trusted. */
export const DEFAULT_MIN_VALID_DAYS = 3;
/**
 * At or under this many days of cover the guard pauses on the first day below the level,
 * without waiting for the second: the product would run out before the confirmation.
 */
export const URGENT_COVER_DAYS = 3;

/** Units ordered on one day for one ASIN. */
export interface DailyUnitsRow {
  /** YYYY-MM-DD. */
  date: string;
  units: number;
}

export interface DaysOfStockInput {
  /**
   * Current fulfillable units, or null when the product has no inventory record
   * at all. Null is NOT zero: "no data" must never be read as "out of stock",
   * or a product missing from the inventory report would have its ads pulled.
   */
  stockQty: number | null;
  /** One row per day that reported sales. Days absent from this list are not counted either way. */
  dailyUnits: DailyUnitsRow[];
  /** Days (YYYY-MM-DD) whose inventory snapshot showed nothing fulfillable. */
  outOfStockDates?: ReadonlySet<string>;
  /** Days (YYYY-MM-DD) on which this guard already had the ads paused. */
  pausedDates?: ReadonlySet<string>;
  /** Where stockQty came from, for the explanation text only (e.g. "FBA inventory report"). */
  stockSource?: string;
  /** Why stockQty is null, when the caller knows more than "no row" (explanation only). */
  stockUnknownReason?: string;
  /** Which report the daily units came from, for the explanation text only. */
  salesSource?: string;
  /** Length of the lookback window, for the explanation text only. */
  windowDays?: number;
  /** Fewest usable days required; below this the result is inconclusive. */
  minValidDays?: number;
}

export interface DaysOfStockOk {
  ok: true;
  /** Days of cover. Infinity when there is stock but no measurable sales. */
  daysRemaining: number;
  /** True when daysRemaining is Infinity — stock that never depletes cannot trigger a pause. */
  infinite: boolean;
  stockQty: number;
  avgDailyUnits: number;
  totalUnits: number;
  validDays: number;
  excludedOutOfStockDays: number;
  excludedPausedDays: number;
  /** One-line arithmetic, written into the rule log's remark. */
  explain: string;
}

export interface DaysOfStockSkip {
  ok: false;
  /**
   * `no_stock_data`        — no inventory record for this ASIN.
   * `insufficient_history` — fewer usable sales days than minValidDays.
   */
  reason: 'no_stock_data' | 'insufficient_history';
  validDays: number;
  excludedOutOfStockDays: number;
  excludedPausedDays: number;
  explain: string;
}

export type DaysOfStockResult = DaysOfStockOk | DaysOfStockSkip;

/** Two decimals, the rounding used throughout the rule engine. */
/**
 * Collapse the rows to one per day, keeping the largest figure for a date.
 *
 * The caller's SQL already de-duplicates, and it must: fba_sales_and_traffic_report
 * has no unique key on (child_asin, date), its saver deletes only by
 * system_event_process_id, and the daily job re-fetches a rolling multi-day window
 * — so the same day genuinely lands in the table several times. Summing those
 * copies would multiply demand and push every pause too late. This is a second
 * line of defence, cheap enough to keep, so a future caller that forgets the
 * GROUP BY produces a conservative number instead of a wrong one.
 */
function dedupeByDate(rows: readonly DailyUnitsRow[]): Map<string, number> {
  const byDate = new Map<string, number>();
  for (const row of rows) {
    const date = String(row?.date ?? '').slice(0, 10);
    if (!date) continue;
    // Junk (negative, NaN, null) reads as no sales rather than poisoning the sum.
    const units = Number(row?.units);
    const safe = Number.isFinite(units) && units > 0 ? units : 0;
    const seen = byDate.get(date);
    if (seen === undefined || safe > seen) byDate.set(date, safe);
  }
  return byDate;
}

/**
 * Days of cover for one ASIN, plus the numbers behind it.
 *
 * Order of the guards matters:
 *   - no inventory record → inconclusive, never a pause;
 *   - stock actually zero → zero days, and no sales history is needed to know
 *     that ads for an out-of-stock product should be off;
 *   - too few usable days → inconclusive, so a brand-new product is never
 *     pulled on the strength of two days of data;
 *   - stock but no measurable sales → infinite cover, so a slow mover is never
 *     pulled either.
 */
export function computeDaysOfStock(input: DaysOfStockInput): DaysOfStockResult {
  const oos = input.outOfStockDates;
  const paused = input.pausedDates;
  const minValidDays = Math.max(1, input.minValidDays ?? DEFAULT_MIN_VALID_DAYS);

  const byDate = dedupeByDate(input.dailyUnits ?? []);

  let totalUnits = 0;
  let validDays = 0;
  let excludedOutOfStockDays = 0;
  let excludedPausedDays = 0;

  for (const [date, units] of byDate) {
    // Only an explained zero is dropped. A zero with no explanation is demand
    // data, and any day with sales is kept whatever else was true of it — the
    // sale happened, and the stock it consumed is gone.
    if (units === 0) {
      if (oos?.has(date)) { excludedOutOfStockDays++; continue; }
      if (paused?.has(date)) { excludedPausedDays++; continue; }
    }
    totalUnits += units;
    validDays++;
  }

  const windowDays = input.windowDays ?? byDate.size;
  const skipped = excludedOutOfStockDays + excludedPausedDays;
  const from = input.salesSource ? ` from the ${input.salesSource}` : '';
  const sample = `${validDays} of ${windowDays} days counted${from}` + (skipped
    ? ` (${skipped} skipped: ${[
        excludedOutOfStockDays ? `${excludedOutOfStockDays} out of stock` : '',
        excludedPausedDays ? `${excludedPausedDays} ads paused` : '',
      ].filter(Boolean).join(', ')})`
    : '');

  const counts = { validDays, excludedOutOfStockDays, excludedPausedDays };

  if (input.stockQty === null || input.stockQty === undefined || !Number.isFinite(Number(input.stockQty))) {
    return {
      ok: false,
      reason: 'no_stock_data',
      ...counts,
      explain:
        (input.stockUnknownReason
          ? `no usable stock figure: ${input.stockUnknownReason}`
          : 'no inventory record found for this product') +
        `, cannot judge days of cover (${sample})`,
    };
  }

  const stockQty = Math.max(0, Math.floor(Number(input.stockQty)));

  if (stockQty === 0) {
    return {
      ok: true,
      daysRemaining: 0,
      infinite: false,
      stockQty: 0,
      avgDailyUnits: validDays > 0 ? round2(totalUnits / validDays) : 0,
      totalUnits,
      ...counts,
      explain:
        `out of stock now (0 fulfillable units${input.stockSource ? `, per the ${input.stockSource}` : ''})` +
        `, 0 days of cover`,
    };
  }

  // Every zero-sales day in the window is explained by ads this rule paused (or the product
  // is too new to have any other day), so there is no demand to measure: a paused product with
  // stock has unlimited cover and can be switched back on. Without this a product paused on a
  // wrong zero (an FBM ad judged on the FBA report) never got its ads back: "0 usable sales
  // days (minimum 3)" held it paused for ever (SCARLETEXBOX, 12 to 16 Dec 2026). An unpaused
  // product has no paused days, so nothing new is ever paused on this path.
  if (validDays < minValidDays && totalUnits === 0 && excludedPausedDays > 0) {
    return {
      ok: true,
      daysRemaining: Number.POSITIVE_INFINITY,
      infinite: true,
      stockQty,
      avgDailyUnits: 0,
      totalUnits,
      ...counts,
      explain:
        `${stockQty} units in stock${input.stockSource ? ` (${input.stockSource})` : ''} ` +
        `with no sales over ${sample}, cover treated as unlimited`,
    };
  }

  if (validDays < minValidDays) {
    return {
      ok: false,
      reason: 'insufficient_history',
      ...counts,
      explain:
        `only ${validDays} usable sales day${validDays === 1 ? '' : 's'} of the last ${windowDays} ` +
        `(minimum ${minValidDays}), not enough history to judge days of cover${skipped ? `; ${skipped} skipped` : ''}`,
    };
  }

  const avgDailyUnits = round2(totalUnits / validDays);

  if (avgDailyUnits <= 0) {
    return {
      ok: true,
      daysRemaining: Number.POSITIVE_INFINITY,
      infinite: true,
      stockQty,
      avgDailyUnits: 0,
      totalUnits,
      ...counts,
      explain:
        `${stockQty} units in stock${input.stockSource ? ` (${input.stockSource})` : ''} ` +
        `with no sales over ${sample}, cover treated as unlimited`,
    };
  }

  const daysRemaining = round2(stockQty / avgDailyUnits);

  return {
    ok: true,
    daysRemaining,
    infinite: false,
    stockQty,
    avgDailyUnits,
    totalUnits,
    ...counts,
    explain:
      `stock ${stockQty}${input.stockSource ? ` (${input.stockSource})` : ''} ` +
      `÷ ${avgDailyUnits} units/day = ${daysRemaining} days of cover (${sample})`,
  };
}

// ─── pause / resume state machine ────────────────────────────────────────────

export type GuardAction = 'pause' | 'resume' | 'hold';

export interface GuardStateSnapshot {
  /** Consecutive days already recorded below the threshold. */
  consecutiveBelowDays: number;
  /** Whether THIS guard currently has the ads paused. */
  isPaused: boolean;
}

export interface GuardDecision {
  action: GuardAction;
  /** Streak value to persist for the next run. */
  consecutiveBelowDays: number;
  /** Why, in the words the rule log shows the seller. */
  reason: string;
}

/**
 * What today's run should do, given what previous runs recorded.
 *
 * Two conditions, both written by the seller in the rule builder:
 *
 *   `pauseMatched`  — their pause condition (typically `days_of_stock < 14`).
 *   `resumeMatched` — their resume condition (typically `days_of_stock >= 21`).
 *
 * This function never sees either threshold, only whether each one held today.
 * That is what keeps the state machine independent of how the seller phrased the
 * conditions — including which operator they chose, which is why the log wording
 * below says "matched the stock condition" rather than naming a direction.
 *
 * The two are separate numbers on purpose. With one threshold for both
 * directions, a product hovering on it flips off and on repeatedly; a resume
 * level set higher than the pause level leaves a band where nothing happens, and
 * the ads only come back once stock has genuinely recovered.
 *
 * Asymmetry by design: pausing waits for `streakDays` consecutive matches so one
 * unusually large order cannot pull a product's ads, while resuming happens on
 * the first run that qualifies. Being slow to switch ads off costs a little
 * wasted spend; being slow to switch them back on costs sales.
 *
 * A resume also requires the pause condition NOT to hold. It normally cannot —
 * the two conditions are complementary — but a seller can set a resume level
 * BELOW their pause level, and then both are true at once in the overlap. Without
 * this the guard would resume on one day, re-pause two days later and repeat.
 * Requiring both means an overlapping pair simply behaves like a single
 * threshold: the ads stay off until stock clears the pause level.
 *
 * Only ads paused by this guard are ever resumed — enforced by the caller, which
 * re-enables the recorded ad ids and nothing else, so a seller's own deliberate
 * pause is never undone.
 */
export function decideGuardAction(
  prev: GuardStateSnapshot,
  signals: { pauseMatched: boolean; resumeMatched: boolean },
  streakDays: number = PAUSE_STREAK_DAYS,
  daysRemaining: number | null = null,
): GuardDecision {
  const needed = Math.max(1, Math.floor(streakDays));
  const seen = Math.max(0, Math.floor(prev.consecutiveBelowDays ?? 0));
  const { pauseMatched, resumeMatched } = signals;

  if (prev.isPaused) {
    if (resumeMatched && !pauseMatched) {
      return {
        action: 'resume',
        consecutiveBelowDays: 0,
        reason: 'stock is back above the resume level, re-enabling the ads this rule paused',
      };
    }
    // Still paused. The streak is only ever an input to the transition INTO a
    // pause, so its value here just has to be consistent for the day the product
    // is resumed and starts over. Held at `needed` while the pause condition
    // still matches rather than incremented, so a product that stays low for
    // months does not grow the counter without bound.
    return {
      action: 'hold',
      consecutiveBelowDays: pauseMatched ? needed : 0,
      reason: pauseMatched
        ? 'still matching the stock condition, ads already paused by this rule'
        : 'stock has not reached the resume level yet, ads stay paused',
    };
  }

  if (!pauseMatched) {
    return { action: 'hold', consecutiveBelowDays: 0, reason: 'stock condition not matched, no change' };
  }

  const streak = seen + 1;
  if (daysRemaining !== null && Number.isFinite(daysRemaining) && daysRemaining <= URGENT_COVER_DAYS && streak < needed) {
    return {
      action: 'pause', consecutiveBelowDays: streak,
      reason: `only ${daysRemaining} days of cover left, too little to wait for a second day below the level, pausing the ads`,
    };
  }
  if (streak >= needed) {
    return { action: 'pause', consecutiveBelowDays: streak, reason: `matched the stock condition for ${streak} consecutive days, pausing the ads` };
  }

  return {
    action: 'hold',
    consecutiveBelowDays: streak,
    reason: `matched the stock condition, day ${streak} of ${needed}, pause pending`,
  };
}

/**
 * The days a product's sales rate is averaged over, with explicit zeros for covered days it
 * sold nothing on. Pure, for the tests.
 *
 * A day counts only when the product's own source (sales & traffic, or the orders report)
 * holds rows for it at all: a day the report failed or has not arrived is a gap, not zero
 * sales. And a product launched inside the window counts from its first day. Counting gaps
 * and pre-launch days as zero spread a fast seller's sales thin (That Mouse: products with 1
 * to 13 units and up to 37 orders a week were never paused).
 */
export function demandSample(i: {
  own: Array<{ date: string; units: number }>;
  ownSource: string | undefined;
  salesTrafficDates: Set<string>;
  orderDates: Set<string>;
  start: string;
  end: string;
  launched: string | null;
}): { dailyUnits: Array<{ date: string; units: number }>; salesSource: string | undefined } {
  const ownByDate = new Map(i.own.map((r) => [r.date, r.units]));
  const sourceDates = i.ownSource
    ? (i.ownSource.startsWith('sales & traffic') ? i.salesTrafficDates : i.orderDates)
    : (i.orderDates.size ? i.orderDates : i.salesTrafficDates);
  const covered = [...sourceDates].filter((d) => d >= i.start && d <= i.end && (!i.launched || d >= i.launched));
  const days = [...new Set([...covered, ...ownByDate.keys()])].sort();
  return {
    dailyUnits: days.map((date) => ({ date, units: ownByDate.get(date) ?? 0 })),
    salesSource: i.ownSource ?? (covered.length ? 'orders report' : undefined),
  };
}

/** A stock figure older than this many days is called out in the stock rule's run summary. */
export const STOCK_STALE_DAYS = 2;
/** A sales report this many days behind the window's end is called out as not arriving. */
const SALES_STALE_DAYS = 3;

/** The stock rule's one-line run summary. Pure, for the tests. */
export function guardRunSummary(c: { checked: number; paused: number; resumed: number; pending: number; skipped: number }): string {
  const parts = [`${c.paused} paused`, `${c.resumed} re-enabled`];
  if (c.pending) parts.push(`${c.pending} below the level (paused if still below tomorrow)`);
  if (c.skipped) parts.push(`${c.skipped} could not be judged`);
  return `Checked ${c.checked} product${c.checked === 1 ? '' : 's'}: ${parts.join(', ')}`;
}

/** Which data the run stood on and what it could not judge, in words. Pure, for the tests. */
export function guardDataNotes(i: {
  today: string; windowEnd: string;
  salesTrafficLatest: string | null; ordersLatest: string | null;
  staleStock: number;
  skipped: Array<{ asin: string; reason: string }>;
}): string {
  const behind = (d: string | null) => (d ? Math.round((Date.parse(`${i.windowEnd}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`)) / 86_400_000) : null);
  const notes: string[] = [];
  const st = behind(i.salesTrafficLatest);
  const or = behind(i.ordersLatest);
  const GUARD_NOTES_MAX_SKIPPED = 5;
  if (st === null) notes.push('Sales & Traffic report: no data');
  else if (st > SALES_STALE_DAYS) notes.push(`Sales & Traffic report stops at ${i.salesTrafficLatest} (not arriving), the orders report is used instead`);
  if (or === null) notes.push('Orders report: no data');
  else if (or > SALES_STALE_DAYS) notes.push(`Orders report stops at ${i.ordersLatest} (not arriving)`);
  if ((st === null || st > SALES_STALE_DAYS) && (or === null || or > SALES_STALE_DAYS)) {
    notes.push('Sales data is out of date, so days of cover may be too high');
  }
  if (i.staleStock) notes.push(`${i.staleStock} product${i.staleStock === 1 ? '' : 's'} with a stock figure more than ${STOCK_STALE_DAYS} days old`);
  if (i.skipped.length) {
    // A few examples only: each product's own log row carries its full reason, and a
    // summary listing 25 long reasons (about 7,000 characters) broke the Logs pop-up layout.
    const shown = i.skipped.slice(0, GUARD_NOTES_MAX_SKIPPED).map(s => `${s.asin}: ${s.reason}`);
    const more = i.skipped.length - shown.length;
    notes.push(`Not judged (${i.skipped.length}): ${shown.join('; ')}${more > 0 ? `; and ${more} more (see each product's row)` : ''}`);
  }
  return notes.length ? notes.join('. ') : 'All data current';
}


// ─── stock per SKU (FBA and merchant-fulfilled offers of one ASIN) ──────────

/**
 * One SKU (offer) of an ASIN and its own stock (repositories/inventory.repository.ts
 * `loadSkuStock`). FBA: Amazon's fulfillable count. FBM (merchant fulfilled): the listing's
 * quantity. `qty` null = unknown, never read as 0.
 */
export interface SkuStock {
  sku: string;
  channel: 'FBA' | 'FBM';
  qty: number | null;
  /** Where qty came from, or why it is unknown. */
  source: string;
  asOf?: string | null;
  /** FBA units Amazon is receiving now (Manage Inventory report), when above 0. */
  receiving?: number;
}

/** "SKU X (FBA)" / "SKU X (merchant fulfilled)". */
export function skuLabel(s: Pick<SkuStock, 'sku' | 'channel'>): string {
  return `SKU ${s.sku} (${s.channel === 'FBA' ? 'FBA' : 'merchant fulfilled'})`;
}

/** "SKU X (FBA): 0 units, per the FBA Manage Inventory report", or "...: stock unknown, <why>". */
export function skuStockText(s: SkuStock): string {
  return s.qty === null
    ? `${skuLabel(s)}: stock unknown, ${s.source}`
    : `${skuLabel(s)}: ${s.qty} unit${s.qty === 1 ? '' : 's'}, per the ${s.source}`;
}

/** The SKU entry of an ad's SKU (case-insensitive), or undefined. */
export function skuStockOf(skus: readonly SkuStock[], sku: string | undefined): SkuStock | undefined {
  const key = String(sku ?? '').trim().toUpperCase();
  return key ? skus.find((s) => s.sku.toUpperCase() === key) : undefined;
}

/**
 * The product's stock when it has a merchant-fulfilled offer: the sum of every SKU's own figure,
 * FBA and FBM. Null when the ASIN is FBA only: the caller then keeps the FBA reports' ASIN figure,
 * as before. The FBA reports alone read an ASIN as out of stock while its FBM offer still had
 * units to sell (That Mouse UK, Dec 2026). SKUs with an unknown figure add nothing here, and their
 * ads are never paused on the other SKUs' figures (`adPauseBlock`). Pure, for the tests.
 */
export function multiOfferStock(skus: readonly SkuStock[]):
  | { qty: number; source: string; asOf: string | null; receiving?: number }
  | { unknown: string }
  | null {
  if (!skus.some((s) => s.channel === 'FBM')) return null;
  const known = skus.filter((s) => s.qty !== null);
  const detail = skus.map(skuStockText).join('; ');
  if (!known.length) return { unknown: `no SKU of this product has a usable stock figure (${detail})` };
  const asOfs = known.map((s) => s.asOf).filter((d): d is string => Boolean(d)).sort();
  const receiving = known.reduce((n, s) => n + (s.receiving ?? 0), 0);
  return {
    qty: known.reduce((n, s) => n + (s.qty ?? 0), 0),
    source: `stock of every SKU together (${detail})`,
    asOf: asOfs[0] ?? null,
    ...(receiving > 0 && { receiving }),
  };
}

/**
 * Why an ad of a low-stock product must NOT be paused, or null when it may be. Each ad is judged
 * on its own SKU: an ad whose SKU has no usable stock figure is left running rather than paused
 * on another SKU's figure. Ads with no SKU, or when no SKU figures could be read at all, follow
 * the product figure (as before) unless the product also sells merchant fulfilled, where the
 * FBA reports say nothing about the ad's offer. Pure, for the tests.
 */
export function adPauseBlock(adSku: string | undefined, skus: readonly SkuStock[]): string | null {
  const multi = skus.some((s) => s.channel === 'FBM');
  if (!adSku) return multi ? 'the ad\'s SKU is not known and the product is sold both FBA and merchant fulfilled, so its own stock cannot be read' : null;
  if (!skus.length) return null;
  const own = skuStockOf(skus, adSku);
  if (!own) return `SKU ${adSku} is in neither the latest listings nor the FBA inventory reports, so its own stock is unknown`;
  if (own.qty === null) return `${skuLabel(own)}: stock unknown, ${own.source}`;
  return null;
}

// ─── inbound stock: may delay a pause, never resumes ─────────────────────────

/**
 * Days of cover counting units Amazon is receiving right now (`receiving`, from the Manage
 * Inventory report) on top of fulfillable stock. Equal to `daysRemaining` when nothing is being
 * received; unlimited when the product sells nothing.
 */
export function coverWithReceiving(i: { stockQty: number; avgDailyUnits: number; daysRemaining: number; receiving: number }): number {
  if (!(i.receiving > 0)) return i.daysRemaining;
  if (!(i.avgDailyUnits > 0)) return Number.POSITIVE_INFINITY;
  return round2((i.stockQty + i.receiving) / i.avgDailyUnits);
}

/**
 * Whether the pause and resume conditions hold today (ad expert review, Nov 2026: "resume only on
 * received stock"). Units being received count toward the PAUSE check only: a shipment already
 * at the warehouse door can hold off a pause, but the ads come back only on stock a buyer can be
 * sent (fulfillable). With no resume level, "resumed" is the pause condition no longer holding
 * on fulfillable stock alone, never because of a shipment still being received.
 *
 * `matches(criteria, metrics)` is the rule engine's evaluateRule, passed in to keep this pure.
 */
export function guardSignals(i: {
  criteria: unknown[];
  resumeCriteria: unknown[];
  /** Fulfillable stock only: days_of_stock, stock_qty, ... */
  metrics: Record<string, number>;
  /** Days of cover with units being received (coverWithReceiving). */
  coverForPause: number;
  receiving: number;
  /** The product is paused by this rule now: then nothing counts but fulfillable stock. */
  isPaused: boolean;
  matches: (criteria: unknown[], metrics: Record<string, number>) => boolean;
}): { pauseMatched: boolean; resumeMatched: boolean } {
  const pauseOn = (m: Record<string, number>): boolean => (i.criteria.length ? i.matches(i.criteria, m) : false);
  const withInbound = i.receiving > 0
    ? { ...i.metrics, days_of_stock: i.coverForPause, stock_qty: (i.metrics['stock_qty'] ?? 0) + i.receiving }
    : i.metrics;
  return {
    // While paused, the pause condition is read on fulfillable stock too: with a resume level
    // under the pause level, a shipment would otherwise clear the pause and switch ads on.
    pauseMatched: pauseOn(i.isPaused ? i.metrics : withInbound),
    resumeMatched: i.resumeCriteria.length ? i.matches(i.resumeCriteria, i.metrics) : !pauseOn(i.metrics),
  };
}

// ─── two stock rules on one product ─────────────────────────────────────────

/** Another running stock rule's saved state for the same product (adv_inventory_guard_state). */
export interface OtherRuleState {
  ruleId: number;
  masterId: number;
  name: string;
  isPaused: boolean;
  consecutiveBelowDays: number;
  /** YYYY-MM-DD of that rule's last live evaluation. */
  lastEvalDate: string | null;
}

/** Another rule's state counts only while it is still being evaluated (its last run is this recent). */
export const OTHER_RULE_FRESH_DAYS = 2;

/**
 * The stock rule that takes over this rule's pause instead of the ads being switched back on.
 *
 * Every stock rule runs on its own and re-enables only the ads IT paused. With two rules on the
 * same product (older duplicates, e.g. pause below 5 / re-enable at 10 beside pause below 14 /
 * re-enable at 21), the looser rule re-enabled at 10 days what the stricter one wanted off until
 * 21, and the stricter one paused it again: on, off, on. So when another running rule still
 * wants the product off (it has it paused, or it is below its own pause level), that rule takes
 * the pause over and re-enables at its own level: the stricter outcome wins. Pure, for the tests.
 */
export function pauseHeir(others: OtherRuleState[], today: string): OtherRuleState | null {
  const freshFrom = Date.parse(`${today}T00:00:00Z`) - OTHER_RULE_FRESH_DAYS * 86_400_000;
  const wanting = others.filter((o) =>
    (o.isPaused || o.consecutiveBelowDays > 0)
    && !!o.lastEvalDate && Date.parse(`${o.lastEvalDate}T00:00:00Z`) >= freshFrom);
  if (!wanting.length) return null;
  // A rule already holding the product paused first, then the longest run below its level.
  return [...wanting].sort((a, b) =>
    Number(b.isPaused) - Number(a.isPaused)
    || b.consecutiveBelowDays - a.consecutiveBelowDays
    || a.masterId - b.masterId)[0]!;
}
