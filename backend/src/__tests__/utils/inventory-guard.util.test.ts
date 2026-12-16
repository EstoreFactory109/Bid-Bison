/**
 * Tests for the inventory guard's arithmetic and its pause/resume state machine.
 *
 * These two functions decide whether a seller's ads go dark, so the cases that
 * matter most are the ones where the answer must be "do nothing":
 *
 *   - no inventory record          → never pause (missing data is not zero stock)
 *   - too little sales history     → never pause (a two-day-old product is not a trend)
 *   - stock but no measurable sales→ never pause (a slow mover has unlimited cover)
 *   - one day inside the pause zone → never pause (that is what the streak is for)
 *
 * and the one case where it must act without any history at all: stock is
 * actually zero.
 *
 * The excluded-day rule is the other half. A zero-sale day is dropped ONLY when
 * something explains it (out of stock, or ads already paused by this guard);
 * an unexplained zero is real demand and is kept, and a spike is always kept
 * because those units genuinely left the warehouse.
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MIN_VALID_DAYS,
  PAUSE_STREAK_DAYS,
  computeDaysOfStock,
  decideGuardAction,
  type DailyUnitsRow,
} from '../../utils/inventory-guard.util.js';

/** Turn a units-per-day list into dated rows, oldest first, ending 2026-01-14. */
const daysFrom = (units: number[]): DailyUnitsRow[] =>
  units.map((u, i) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, units: u }));

const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  expect(r.ok).toBe(true);
  return r as Extract<T, { ok: true }>;
};

const skipped = <T extends { ok: boolean }>(r: T): Extract<T, { ok: false }> => {
  expect(r.ok).toBe(false);
  return r as Extract<T, { ok: false }>;
};

describe('computeDaysOfStock, the worked example from the spec', () => {
  // 8, 10, 9, 0(out of stock — skip), 11, 45(real spike — keep), 9, 8, 10, 7, 9, 10, 8, 9
  const units = [8, 10, 9, 0, 11, 45, 9, 8, 10, 7, 9, 10, 8, 9];
  const outOfStockDates = new Set(['2026-01-04']);

  it('drops the out-of-stock day, keeps the spike, and divides by the days that remain', () => {
    const r = ok(computeDaysOfStock({ stockQty: 120, dailyUnits: daysFrom(units), outOfStockDates, windowDays: 14 }));

    expect(r.validDays).toBe(13);
    expect(r.totalUnits).toBe(153);
    expect(r.avgDailyUnits).toBeCloseTo(11.77, 2);
    expect(r.daysRemaining).toBeCloseTo(10.2, 1);
    expect(r.excludedOutOfStockDays).toBe(1);
    expect(r.excludedPausedDays).toBe(0);
  });

  it('explains itself in the words the log will show', () => {
    const r = ok(computeDaysOfStock({ stockQty: 120, dailyUnits: daysFrom(units), outOfStockDates, windowDays: 14 }));

    expect(r.explain).toContain('stock 120');
    expect(r.explain).toContain('13 of 14 days counted');
    expect(r.explain).toContain('1 out of stock');
  });

  it('would report a slower product, and so a later pause, if the zero day were counted', () => {
    const withZeroCounted = ok(computeDaysOfStock({ stockQty: 120, dailyUnits: daysFrom(units), windowDays: 14 }));
    const withZeroDropped = ok(computeDaysOfStock({ stockQty: 120, dailyUnits: daysFrom(units), outOfStockDates, windowDays: 14 }));

    // 153/14 = 10.93/day → 10.98 days, vs 153/13 = 11.77/day → 10.2 days.
    expect(withZeroCounted.avgDailyUnits).toBeLessThan(withZeroDropped.avgDailyUnits);
    expect(withZeroCounted.daysRemaining).toBeGreaterThan(withZeroDropped.daysRemaining);
  });
});

describe('computeDaysOfStock, which zero-sale days count', () => {
  it('keeps an unexplained zero-sale day: that is real demand data', () => {
    const r = ok(computeDaysOfStock({ stockQty: 100, dailyUnits: daysFrom([10, 0, 10, 10]), windowDays: 4 }));

    expect(r.validDays).toBe(4);
    expect(r.totalUnits).toBe(30);
    expect(r.avgDailyUnits).toBe(7.5);
    expect(r.excludedOutOfStockDays).toBe(0);
  });

  it('drops a zero-sale day when this guard had the ads paused', () => {
    const r = ok(computeDaysOfStock({
      stockQty: 100,
      dailyUnits: daysFrom([10, 0, 10, 10]),
      pausedDates: new Set(['2026-01-02']),
      windowDays: 4,
    }));

    expect(r.validDays).toBe(3);
    expect(r.avgDailyUnits).toBe(10);
    expect(r.excludedPausedDays).toBe(1);
    expect(r.explain).toContain('1 ads paused');
  });

  it('KEEPS a day that sold, even when it is marked out of stock, those units really left', () => {
    const r = ok(computeDaysOfStock({
      stockQty: 100,
      dailyUnits: daysFrom([10, 6, 10, 10]),
      // The snapshot said nothing fulfillable, yet 6 units sold that day.
      outOfStockDates: new Set(['2026-01-02']),
      windowDays: 4,
    }));

    expect(r.validDays).toBe(4);
    expect(r.totalUnits).toBe(36);
    expect(r.excludedOutOfStockDays).toBe(0);
  });

  it('counts a day only once when the same date arrives twice, and takes the larger figure', () => {
    // fba_sales_and_traffic_report has no unique key on (child_asin, date), so
    // the same day really does land in the table more than once. Summing the
    // copies would double demand and delay every pause.
    const rows: DailyUnitsRow[] = [
      { date: '2026-01-01', units: 10 },
      { date: '2026-01-01', units: 12 },
      { date: '2026-01-02', units: 10 },
      { date: '2026-01-03', units: 10 },
    ];
    const r = ok(computeDaysOfStock({ stockQty: 100, dailyUnits: rows, windowDays: 3 }));

    expect(r.validDays).toBe(3);
    expect(r.totalUnits).toBe(32);
  });

  it('reads junk units (negative, NaN, missing) as no sales rather than poisoning the sum', () => {
    const rows = [
      { date: '2026-01-01', units: 10 },
      { date: '2026-01-02', units: -5 },
      { date: '2026-01-03', units: Number.NaN },
      { date: '2026-01-04', units: undefined as unknown as number },
    ];
    const r = ok(computeDaysOfStock({ stockQty: 100, dailyUnits: rows, windowDays: 4 }));

    expect(r.totalUnits).toBe(10);
    expect(r.validDays).toBe(4);
  });

  it('ignores rows with no usable date', () => {
    const rows = [
      { date: '2026-01-01', units: 10 },
      { date: '', units: 99 },
      { date: null as unknown as string, units: 99 },
    ];
    const r = ok(computeDaysOfStock({ stockQty: 100, dailyUnits: rows, minValidDays: 1 }));

    expect(r.validDays).toBe(1);
    expect(r.totalUnits).toBe(10);
  });

  it('accepts a full ISO timestamp as a date', () => {
    const rows = [{ date: '2026-01-01T00:00:00.000Z', units: 10 }];
    const r = ok(computeDaysOfStock({ stockQty: 50, dailyUnits: rows, minValidDays: 1 }));

    expect(r.validDays).toBe(1);
    expect(r.daysRemaining).toBe(5);
  });
});

describe('computeDaysOfStock, the cases that must never pause', () => {
  it('reports no_stock_data when there is no inventory record: missing is not zero', () => {
    const r = skipped(computeDaysOfStock({ stockQty: null, dailyUnits: daysFrom([10, 10, 10, 10]), windowDays: 4 }));

    expect(r.reason).toBe('no_stock_data');
    expect(r.explain).toContain('no inventory record');
  });

  it('treats an unusable stock figure as no data, not as zero stock', () => {
    for (const bogus of [Number.NaN, undefined as unknown as number]) {
      const r = skipped(computeDaysOfStock({ stockQty: bogus, dailyUnits: daysFrom([10, 10, 10]) }));
      expect(r.reason).toBe('no_stock_data');
    }
  });

  it('reports insufficient_history below the minimum usable days', () => {
    const r = skipped(computeDaysOfStock({ stockQty: 100, dailyUnits: daysFrom([10, 12]), windowDays: 14 }));

    expect(r.reason).toBe('insufficient_history');
    expect(r.validDays).toBe(2);
    expect(r.explain).toContain('minimum 3');
  });

  it('counts only the days that survived exclusion towards the minimum', () => {
    // Four days of data, three of them explained zeros → one usable day.
    const r = skipped(computeDaysOfStock({
      stockQty: 100,
      dailyUnits: daysFrom([10, 0, 0, 0]),
      outOfStockDates: new Set(['2026-01-02', '2026-01-03', '2026-01-04']),
      windowDays: 4,
    }));

    expect(r.reason).toBe('insufficient_history');
    expect(r.validDays).toBe(1);
    expect(r.excludedOutOfStockDays).toBe(3);
  });

  it('treats a paused product with stock and no sales as unlimited cover, so its ads can resume', () => {
    // Every zero day was an ads-paused day: nothing to measure (SCARLETEXBOX, Dec 2026).
    const r = ok(computeDaysOfStock({
      stockQty: 13,
      dailyUnits: daysFrom([0, 0, 0, 0]),
      pausedDates: new Set(['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04']),
      windowDays: 4,
    }));
    expect(r.infinite).toBe(true);
    expect(r.daysRemaining).toBe(Number.POSITIVE_INFINITY);
  });

  it('still refuses to judge an unpaused product with no usable days', () => {
    const r = skipped(computeDaysOfStock({ stockQty: 13, dailyUnits: daysFrom([0, 0]), windowDays: 14 }));
    expect(r.reason).toBe('insufficient_history');
  });

  it('honours a caller-supplied minimum', () => {
    const strict = skipped(computeDaysOfStock({ stockQty: 100, dailyUnits: daysFrom([10, 10, 10, 10]), minValidDays: 7 }));
    expect(strict.reason).toBe('insufficient_history');

    const lenient = ok(computeDaysOfStock({ stockQty: 100, dailyUnits: daysFrom([10]), minValidDays: 1 }));
    expect(lenient.daysRemaining).toBe(10);
  });

  it('never lets a minimum below 1 wave through an empty sample', () => {
    const r = skipped(computeDaysOfStock({ stockQty: 100, dailyUnits: [], minValidDays: 0 }));
    expect(r.reason).toBe('insufficient_history');
  });

  it('treats stock with no measurable sales as unlimited cover', () => {
    const r = ok(computeDaysOfStock({ stockQty: 100, dailyUnits: daysFrom([0, 0, 0, 0]), windowDays: 4 }));

    expect(r.infinite).toBe(true);
    expect(r.daysRemaining).toBe(Number.POSITIVE_INFINITY);
    expect(r.avgDailyUnits).toBe(0);
    expect(r.explain).toContain('unlimited');
  });

  it('leaves infinite cover above any threshold a seller could set', () => {
    const r = ok(computeDaysOfStock({ stockQty: 1, dailyUnits: daysFrom([0, 0, 0]), windowDays: 3 }));
    expect(r.daysRemaining < 365).toBe(false);
  });
});

describe('computeDaysOfStock, zero stock', () => {
  it('reports zero days with no sales history at all: out of stock needs no trend', () => {
    const r = ok(computeDaysOfStock({ stockQty: 0, dailyUnits: [], windowDays: 14 }));

    expect(r.daysRemaining).toBe(0);
    expect(r.infinite).toBe(false);
    expect(r.explain).toContain('out of stock now');
  });

  it('reports zero days for a negative stock figure rather than negative cover', () => {
    const r = ok(computeDaysOfStock({ stockQty: -3, dailyUnits: daysFrom([10, 10, 10]) }));

    expect(r.stockQty).toBe(0);
    expect(r.daysRemaining).toBe(0);
  });

  it('floors a fractional stock figure', () => {
    const r = ok(computeDaysOfStock({ stockQty: 10.9, dailyUnits: daysFrom([2, 2, 2]) }));

    expect(r.stockQty).toBe(10);
    expect(r.daysRemaining).toBe(5);
  });
});

describe('decideGuardAction, two thresholds, and an asymmetric wait', () => {
  const notPaused = { consecutiveBelowDays: 0, isPaused: false };

  // The usual shape: complementary conditions, e.g. pause under 14 days of cover,
  // resume at 21 or more. `low` is inside the pause zone, `recovered` is inside the
  // resume zone, and `band` is the gap between them where neither holds.
  const low = { pauseMatched: true, resumeMatched: false };
  const recovered = { pauseMatched: false, resumeMatched: true };
  const band = { pauseMatched: false, resumeMatched: false };

  it('holds on the first day in the pause zone and says so', () => {
    const d = decideGuardAction(notPaused, low);

    expect(d.action).toBe('hold');
    expect(d.consecutiveBelowDays).toBe(1);
    expect(d.reason).toContain('day 1 of 2');
  });

  it('pauses on the second consecutive day', () => {
    const d = decideGuardAction({ consecutiveBelowDays: 1, isPaused: false }, low);

    expect(d.action).toBe('pause');
    expect(d.consecutiveBelowDays).toBe(2);
    expect(d.reason).toContain('2 consecutive days');
  });

  it('resets the streak on a day that leaves the pause zone', () => {
    const d = decideGuardAction({ consecutiveBelowDays: 1, isPaused: false }, recovered);

    expect(d.action).toBe('hold');
    expect(d.consecutiveBelowDays).toBe(0);
  });

  it('so one spike day cannot pause a product', () => {
    // low, recovered, low → never two in a row, so never a pause.
    let state = notPaused;
    for (const signals of [low, recovered, low]) {
      const d = decideGuardAction(state, signals);
      expect(d.action).not.toBe('pause');
      state = { consecutiveBelowDays: d.consecutiveBelowDays, isPaused: false };
    }
  });

  it('resumes on the FIRST run that reaches the resume level, with no wait', () => {
    const d = decideGuardAction({ consecutiveBelowDays: 2, isPaused: true }, recovered);

    expect(d.action).toBe('resume');
    expect(d.consecutiveBelowDays).toBe(0);
    expect(d.reason).toContain('re-enabling');
  });

  it('holds while paused and still in the pause zone, without growing the counter', () => {
    const d = decideGuardAction({ consecutiveBelowDays: 2, isPaused: true }, low);

    expect(d.action).toBe('hold');
    expect(d.consecutiveBelowDays).toBe(PAUSE_STREAK_DAYS);
    expect(d.reason).toContain('already paused');
  });

  it('does not pause twice: a paused product in the pause zone stays a hold for months', () => {
    let state = { consecutiveBelowDays: 2, isPaused: true };
    for (let day = 0; day < 60; day++) {
      const d = decideGuardAction(state, low);
      expect(d.action).toBe('hold');
      expect(d.consecutiveBelowDays).toBe(PAUSE_STREAK_DAYS);
      state = { consecutiveBelowDays: d.consecutiveBelowDays, isPaused: true };
    }
  });

  it('holds quietly when nothing is paused and cover is fine', () => {
    const d = decideGuardAction(notPaused, recovered);

    expect(d.action).toBe('hold');
    expect(d.reason).toContain('not matched, no change');
  });

  /**
   * THE POINT OF THE SECOND THRESHOLD. Between the pause level and the (higher)
   * resume level neither condition holds. A paused product must STAY paused
   * there — resuming would put the ads back on at cover the seller told us is not
   * yet a recovery, and the product would drop straight back into the pause zone.
   */
  describe('the band between the two levels', () => {
    it('keeps a paused product paused, and explains that it is waiting', () => {
      const d = decideGuardAction({ consecutiveBelowDays: 2, isPaused: true }, band);

      expect(d.action).toBe('hold');
      expect(d.reason).toContain('resume level');
    });

    it('clears the streak there, so recovery starts the count over', () => {
      const d = decideGuardAction({ consecutiveBelowDays: 2, isPaused: true }, band);
      expect(d.consecutiveBelowDays).toBe(0);
    });

    it('leaves an unpaused product alone', () => {
      const d = decideGuardAction(notPaused, band);

      expect(d.action).toBe('hold');
      expect(d.consecutiveBelowDays).toBe(0);
    });

    it('does not pause a product just for sitting in the band', () => {
      let state = notPaused;
      for (let day = 0; day < 10; day++) {
        const d = decideGuardAction(state, band);
        expect(d.action).toBe('hold');
        state = { consecutiveBelowDays: d.consecutiveBelowDays, isPaused: false };
      }
    });
  });

  /**
   * A seller can set a resume level BELOW their pause level, and then both
   * conditions hold at once in the overlap. Resuming there would switch the ads on
   * while stock is still inside the pause zone, and two days later they would be
   * paused again — on and off every three days, forever.
   */
  describe('an overlapping pair (resume level below the pause level)', () => {
    const both = { pauseMatched: true, resumeMatched: true };

    it('refuses to resume while the pause condition also holds', () => {
      const d = decideGuardAction({ consecutiveBelowDays: 2, isPaused: true }, both);

      expect(d.action).toBe('hold');
      expect(d.reason).toContain('already paused');
    });

    it('behaves like a single threshold: the ads come back only once stock clears the pause level', () => {
      const state = { consecutiveBelowDays: 2, isPaused: true };
      for (let day = 0; day < 5; day++) {
        expect(decideGuardAction(state, both).action).toBe('hold');
      }
      expect(
        decideGuardAction(state, { pauseMatched: false, resumeMatched: true }).action,
      ).toBe('resume');
    });
  });

  it('takes at least three days to complete an off-then-on cycle', () => {
    // Day 1 in the pause zone → hold. Day 2 → pause. Day 3 recovered → resume.
    const day1 = decideGuardAction(notPaused, low);
    expect(day1.action).toBe('hold');

    const day2 = decideGuardAction({ consecutiveBelowDays: day1.consecutiveBelowDays, isPaused: false }, low);
    expect(day2.action).toBe('pause');

    const day3 = decideGuardAction({ consecutiveBelowDays: day2.consecutiveBelowDays, isPaused: true }, recovered);
    expect(day3.action).toBe('resume');
  });

  it('honours a caller-supplied streak length', () => {
    const first = decideGuardAction(notPaused, low, 3);
    expect(first.action).toBe('hold');
    expect(first.reason).toContain('day 1 of 3');

    const second = decideGuardAction({ consecutiveBelowDays: 1, isPaused: false }, low, 3);
    expect(second.action).toBe('hold');

    const third = decideGuardAction({ consecutiveBelowDays: 2, isPaused: false }, low, 3);
    expect(third.action).toBe('pause');
  });

  it('pauses on the first match when the streak length is 1', () => {
    expect(decideGuardAction(notPaused, low, 1).action).toBe('pause');
  });

  it('treats a nonsensical streak length as 1 rather than pausing never', () => {
    for (const bogus of [0, -5, 0.4]) {
      expect(decideGuardAction(notPaused, low, bogus).action).toBe('pause');
    }
  });

  it('repairs a corrupt stored streak instead of trusting it', () => {
    const d = decideGuardAction({ consecutiveBelowDays: -7, isPaused: false }, low);

    expect(d.consecutiveBelowDays).toBe(1);
    expect(d.action).toBe('hold');
  });

  it('exports the defaults the rest of the system reads', () => {
    expect(PAUSE_STREAK_DAYS).toBe(2);
    expect(DEFAULT_MIN_VALID_DAYS).toBe(3);
  });
});

describe('computeDaysOfStock, the explanation names its source', () => {
  /**
   * The log line is the only place a seller can see WHY their ads went off, and
   * "0 fulfillable units" reads very differently depending on which report said
   * so. The FBA inventory report's 0 is Amazon's own count; a 0 in the listings
   * table can just be an un-synced FBA row (that column is `int DEFAULT 0`), which
   * is why the worker refuses to read it as out of stock at all.
   */
  it('names the source on a normal verdict', () => {
    const r = ok(computeDaysOfStock({
      stockQty: 100,
      stockSource: 'FBA inventory report',
      dailyUnits: daysFrom([10, 10, 10]),
    }));

    expect(r.explain).toContain('stock 100 (FBA inventory report)');
  });

  it('names the source when it reports zero stock', () => {
    const r = ok(computeDaysOfStock({ stockQty: 0, stockSource: 'FBA inventory report', dailyUnits: [] }));

    expect(r.daysRemaining).toBe(0);
    expect(r.explain).toContain('per the FBA inventory report');
  });

  it('gives the caller-supplied reason when the figure is unusable', () => {
    const r = skipped(computeDaysOfStock({
      stockQty: null,
      stockUnknownReason: 'its listing shows 0, which is also what an un-synced FBA listing shows',
      dailyUnits: daysFrom([10, 10, 10]),
    }));

    expect(r.reason).toBe('no_stock_data');
    expect(r.explain).toContain('no usable stock figure');
    expect(r.explain).toContain('un-synced FBA listing');
  });

  it('falls back to the plain wording when no reason is supplied', () => {
    const r = skipped(computeDaysOfStock({ stockQty: null, dailyUnits: daysFrom([10, 10, 10]) }));
    expect(r.explain).toContain('no inventory record found');
  });

  it('works with no source at all, it is explanation only, never a condition', () => {
    const withSource = ok(computeDaysOfStock({ stockQty: 60, stockSource: 'listings report', dailyUnits: daysFrom([10, 10, 10]) }));
    const without = ok(computeDaysOfStock({ stockQty: 60, dailyUnits: daysFrom([10, 10, 10]) }));

    expect(withSource.daysRemaining).toBe(without.daysRemaining);
    expect(withSource.avgDailyUnits).toBe(without.avgDailyUnits);
  });
});

describe('computeDaysOfStock, the explanation names the sales source', () => {
  /**
   * Demand can come from Amazon's sales & traffic rollup or, when that report is
   * missing for an account, from the all-orders flat file. The two are not equally
   * authoritative, so the log has to say which one a verdict rests on.
   */
  it('names the source in the sample text', () => {
    const r = ok(computeDaysOfStock({
      stockQty: 100,
      dailyUnits: daysFrom([10, 10, 10, 10]),
      salesSource: 'orders report',
      windowDays: 4,
    }));

    expect(r.explain).toContain('4 of 4 days counted from the orders report');
  });

  it('keeps the excluded-day note alongside the source', () => {
    const r = ok(computeDaysOfStock({
      stockQty: 100,
      dailyUnits: daysFrom([10, 0, 10, 10]),
      outOfStockDates: new Set(['2026-01-02']),
      salesSource: 'sales & traffic report',
      windowDays: 4,
    }));

    expect(r.explain).toContain('from the sales & traffic report');
    expect(r.explain).toContain('1 out of stock');
  });

  it('reads the same without a source, it is explanation only', () => {
    const withSource = ok(computeDaysOfStock({ stockQty: 90, dailyUnits: daysFrom([10, 10, 10]), salesSource: 'orders report' }));
    const without = ok(computeDaysOfStock({ stockQty: 90, dailyUnits: daysFrom([10, 10, 10]) }));

    expect(withSource.daysRemaining).toBe(without.daysRemaining);
    expect(without.explain).not.toContain('from the');
  });
});

describe('computeDaysOfStock, a sparse-selling product', () => {
  /**
   * THE ERROR THIS GUARDS AGAINST. Most products do not sell every day. If the
   * average is taken over only the days that HAVE a sales row, a product with 6
   * units across 4 days of a 14-day window reads 1.5/day instead of 0.43/day —
   * so 2 units in stock look like 1.3 days of cover rather than 4.7, and its ads
   * come down three days early.
   *
   * The caller is responsible for handing over every day the sales source covered,
   * zeros included; these tests pin the arithmetic that depends on it.
   */
  const sparse = [0, 0, 2, 0, 0, 0, 1, 0, 0, 3, 0, 0, 0, 0]; // 6 units over 14 days

  it('averages over all supplied days, not just the selling ones', () => {
    const r = ok(computeDaysOfStock({ stockQty: 2, dailyUnits: daysFrom(sparse), windowDays: 14 }));

    expect(r.validDays).toBe(14);
    expect(r.totalUnits).toBe(6);
    expect(r.avgDailyUnits).toBeCloseTo(0.43, 2);
    expect(r.daysRemaining).toBeCloseTo(4.65, 1);
  });

  it('reads 3.5x faster, and pauses far too early, if only the selling days are given', () => {
    const onlySellingDays = [
      { date: '2026-01-03', units: 2 },
      { date: '2026-01-07', units: 1 },
      { date: '2026-01-10', units: 3 },
    ];
    const wrong = ok(computeDaysOfStock({ stockQty: 2, dailyUnits: onlySellingDays, windowDays: 14 }));
    const right = ok(computeDaysOfStock({ stockQty: 2, dailyUnits: daysFrom(sparse), windowDays: 14 }));

    expect(wrong.avgDailyUnits).toBe(2);
    expect(wrong.daysRemaining).toBe(1);
    expect(right.daysRemaining).toBeGreaterThan(wrong.daysRemaining * 4);
  });

  it('still drops an explained zero, so an out-of-stock day is not mistaken for slow selling', () => {
    const r = ok(computeDaysOfStock({
      stockQty: 2,
      dailyUnits: daysFrom(sparse),
      outOfStockDates: new Set(['2026-01-01', '2026-01-02']),
      windowDays: 14,
    }));

    expect(r.validDays).toBe(12);
    expect(r.excludedOutOfStockDays).toBe(2);
    expect(r.avgDailyUnits).toBeCloseTo(0.5, 2);
  });

  it('treats a product that sold nothing across a covered window as unlimited cover', () => {
    const r = ok(computeDaysOfStock({
      stockQty: 40,
      dailyUnits: daysFrom(new Array(14).fill(0)),
      windowDays: 14,
    }));

    expect(r.infinite).toBe(true);
    expect(r.explain).toContain('unlimited');
  });
});
