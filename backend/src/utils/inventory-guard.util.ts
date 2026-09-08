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

/** Consecutive days below the threshold required before ads are paused. */
export const PAUSE_STREAK_DAYS = 2;

/** Fewest usable sales days needed before a days-of-cover figure is trusted. */
export const DEFAULT_MIN_VALID_DAYS = 3;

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
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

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
        ` — cannot judge days of cover (${sample})`,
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
        ` — 0 days of cover`,
    };
  }

  if (validDays < minValidDays) {
    return {
      ok: false,
      reason: 'insufficient_history',
      ...counts,
      explain:
        `only ${validDays} usable sales day${validDays === 1 ? '' : 's'} of the last ${windowDays} ` +
        `(minimum ${minValidDays}) — not enough history to judge days of cover${skipped ? `; ${skipped} skipped` : ''}`,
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
        `with no sales over ${sample} — cover treated as unlimited`,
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
): GuardDecision {
  const needed = Math.max(1, Math.floor(streakDays));
  const seen = Math.max(0, Math.floor(prev.consecutiveBelowDays ?? 0));
  const { pauseMatched, resumeMatched } = signals;

  if (prev.isPaused) {
    if (resumeMatched && !pauseMatched) {
      return {
        action: 'resume',
        consecutiveBelowDays: 0,
        reason: 'stock is back above the resume level — re-enabling the ads this rule paused',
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
        ? 'still matching the stock condition — ads already paused by this rule'
        : 'stock has not reached the resume level yet — ads stay paused',
    };
  }

  if (!pauseMatched) {
    return { action: 'hold', consecutiveBelowDays: 0, reason: 'stock condition not matched — no change' };
  }

  const streak = seen + 1;
  if (streak >= needed) {
    return { action: 'pause', consecutiveBelowDays: streak, reason: `matched the stock condition for ${streak} consecutive days — pausing the ads` };
  }

  return {
    action: 'hold',
    consecutiveBelowDays: streak,
    reason: `matched the stock condition — day ${streak} of ${needed}, pause pending`,
  };
}
