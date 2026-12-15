/**
 * The AI Check Report adds up: every checked keyword lands in exactly one group, and the groups,
 * the tabs and the headline all sum to the number checked (That Mouse, 13 Dec 2026: the boxes
 * summed to 2,444 of 2,494, the dialog to 2,490, and 345 keywords the seller had changed were
 * counted as "On track").
 */

import { describe, expect, it } from 'vitest';
import {
  CHECK_BUCKET_ORDER, bucketsOfRun, countsOfBuckets, headlineFor, partitionCheck,
  type CheckBuckets, type CheckPartitionInput,
} from '../../utils/ai-check.util.js';

const ids = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => String(from + i));
const empty: CheckPartitionInput = {
  seen: [], raised: [], lowered: [], kept: [], measuring: [], manualProtected: [], locked: [], holdout: [],
  held: new Map(), watching: [], notApplied: [],
};
const groupSum = (b: CheckBuckets): number => CHECK_BUCKET_ORDER.reduce((s, k) => s + b[k], 0) + b.other;

describe('partitionCheck', () => {
  it('puts a keyword in two strategies in one group only: changed wins over measuring', () => {
    const { buckets, bucketOf } = partitionCheck({
      ...empty, seen: ids(1, 10), raised: ['1'], lowered: ['2'], measuring: ['1', '2', '3'],
    });
    expect(bucketOf.get('1')).toBe('raised');
    expect(bucketOf.get('2')).toBe('lowered');
    expect(buckets).toMatchObject({ raised: 1, lowered: 1, measuring: 1, on_track: 7, total: 10 });
  });

  it('never counts a keyword the seller changed or locked as on track', () => {
    const { buckets } = partitionCheck({
      ...empty, seen: ids(1, 10), manualProtected: ['1', '2'], locked: ['3', '99'],
    });
    // '99' is locked but was not checked: not counted.
    expect(buckets).toMatchObject({ yours: 3, yours_changed: 2, yours_locked: 1, on_track: 7, total: 10 });
  });

  it('splits held back into raises and cuts that add up to the group', () => {
    const { buckets } = partitionCheck({
      ...empty, seen: ids(1, 6), held: new Map([['1', 'raise'], ['2', 'cut'], ['3', 'cut']]), lowered: ['3'],
    });
    expect(buckets).toMatchObject({ held: 2, held_raises: 1, held_cuts: 1, lowered: 1 });
  });

  it('gives a change that did not go through its own group, not on track', () => {
    const { buckets } = partitionCheck({ ...empty, seen: ids(1, 5), notApplied: ['1', '2'], held: new Map([['2', 'raise']]) });
    expect(buckets).toMatchObject({ not_applied: 1, held: 1, on_track: 3 });
  });

  it('counts a keyword decided but not walked this check (e.g. measuring with no data) in the total', () => {
    const { buckets } = partitionCheck({ ...empty, seen: ids(1, 3), measuring: ['50'] });
    expect(buckets.total).toBe(4);
    expect(groupSum(buckets)).toBe(buckets.total);
  });

  it('always adds up, whatever overlaps', () => {
    const { buckets } = partitionCheck({
      seen: ids(1, 100), raised: ids(1, 10), lowered: ids(5, 20), kept: ids(15, 30), measuring: ids(25, 60),
      manualProtected: ids(55, 70), locked: ids(68, 75), holdout: ids(70, 78), watching: ids(40, 90),
      held: new Map(ids(75, 95).map((id) => [id, 'cut' as const])), notApplied: ids(90, 99),
    });
    expect(groupSum(buckets)).toBe(100);
    expect(buckets.total).toBe(100);
    expect((buckets.held_raises ?? 0) + (buckets.held_cuts ?? 0)).toBe(buckets.held);
    expect(buckets.yours_changed + buckets.yours_locked).toBe(buckets.yours);
  });

  it('feeds a headline whose groups add up to the number checked', () => {
    const { buckets } = partitionCheck({
      ...empty, seen: ids(1, 20), raised: ['1'], lowered: ['2', '3'], manualProtected: ['4'],
      held: new Map([['5', 'raise'], ['6', 'cut']]), watching: ['7'], holdout: ['8'],
    });
    const line = headlineFor({ strategies: 1, campaigns: 1, judged_worked: 0, judged_flat: 0, judged_worse: 0, ...countsOfBuckets(buckets) });
    expect(line).toBe(
      'AI checked 20 keywords: 12 already fine and left alone; 3 bids adjusted (1 raised, 2 lowered); ' +
      '2 changes held back (1 raise, 1 cut); 1 with spend and no sale yet, watched; ' +
      '1 keyword left alone because you changed its bid in the last 14 days; 1 held back unchanged as a comparison group.');
    const nums = [...line.split(':')[1]!.trim().matchAll(/(?:^|; )(\d+)/g)].map((m) => Number(m[1]));
    expect(nums.reduce((s, x) => s + x, 0)).toBe(20);
  });
});

describe('bucketsOfRun', () => {
  // That Mouse, check 40 (13 Dec 2026), as stored before the groups were recorded.
  const thatMouse = {
    seen: 2494, raised: 19, lowered: 48, measuring: 341, kept: 17, left_alone: 1302, holdout: 6, held: 46, watching: 717,
    headline: 'AI checked 2,494 keywords: 1,302 already fine and left alone; 67 bids adjusted; 345 keywords left alone because you changed their bids in the last 14 days; 717 with spend',
  };

  it('rebuilds an older check: seller-changed keywords out of on track, keywords in two groups counted once, the rest as other', () => {
    // Rows: 3 keywords measuring for one strategy were raised / lowered by the other.
    const b = bucketsOfRun(thatMouse, { raised: 19, lowered: 48, kept: 17, measuring: 338, held: 46 });
    expect(b).toMatchObject({ on_track: 957, yours: 345, measuring: 338, held: 46, watching: 717, holdout: 6, other: 1 });
    expect(b.total).toBe(2494);
    expect(groupSum(b)).toBe(b.total);
    expect(b.held_raises).toBeNull();
  });

  it('uses the columns when the rows cannot be read, never showing fewer than checked', () => {
    const b = bucketsOfRun(thatMouse, null);
    expect(groupSum(b)).toBe(b.total);
    expect(b.total).toBeGreaterThanOrEqual(2494);
  });

  it('reads the stored groups of a new check as they are', () => {
    const stored: CheckBuckets = {
      total: 10, on_track: 4, raised: 1, lowered: 1, held: 1, watching: 1, kept: 0, measuring: 1, yours: 1, holdout: 0,
      not_applied: 0, other: 0, held_raises: 1, held_cuts: 0, yours_changed: 0, yours_locked: 1,
    };
    expect(bucketsOfRun({ seen: 10, buckets: JSON.stringify(stored) })).toEqual(stored);
  });
});
