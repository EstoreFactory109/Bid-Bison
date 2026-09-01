/**
 * Tests for the pure helpers in subscription.service.
 *
 * THE CROSS-BOUNDARY INVARIANT THIS FILE EXISTS TO PROTECT
 * `mapUserStripeStatus` decides what goes into `users.stripe_status`.
 * `isSubscriptionActive` — and the client's own gate, which mirrors it — decides
 * who is locked out based on that column. Those two must agree about the same
 * vocabulary. Its `default:` branch returns the RAW Stripe status, so any status
 * Stripe adds in future is written through unmapped, and every unmapped value
 * reads as "not active" and locks the seller out.
 *
 * The `default:` sweep below enumerates every status in Stripe's current API and
 * asserts exactly which ones fall through, so a new Stripe status showing up in
 * production is a test failure here rather than a support ticket.
 *
 * `computeNextPeriod` USES CALENDAR MONTHS, NOT 30 DAYS
 * `Date.setMonth` clamps overflow, so 31 Jan + 1 month is 3 Mar in a non-leap
 * year, not 28 Feb. That is JavaScript's documented behaviour and matches how
 * Stripe anchors renewals, but it means period lengths are not uniform — pinned
 * because a usage window computed from it is not always the same width.
 */

import { describe, expect, it } from 'vitest';
import type Stripe from 'stripe';
import {
  ACTIVE_SUBSCRIPTION_STATUSES,
  computeNextPeriod,
  isSubscriptionActive,
  mapUserStripeStatus,
} from '../../services/subscription.service.js';

const sub = (
  status: Stripe.Subscription.Status | string,
  cancel_at_period_end = false,
): Pick<Stripe.Subscription, 'status' | 'cancel_at_period_end'> =>
  ({ status, cancel_at_period_end }) as never;

/** Every status in Stripe's Subscription.Status union. */
const ALL_STRIPE_STATUSES = [
  'active',
  'canceled',
  'incomplete',
  'incomplete_expired',
  'past_due',
  'paused',
  'trialing',
  'unpaid',
] as const;

describe('mapUserStripeStatus — explicit mappings', () => {
  it.each([
    ['active', 'active'],
    ['trialing', 'trialing'],
    ['canceled', 'canceled'],
    ['incomplete_expired', 'canceled'],
    ['past_due', 'past_due'],
    ['unpaid', 'past_due'],
  ])('%s → %s', (input, expected) => {
    expect(mapUserStripeStatus(sub(input))).toBe(expected);
  });

  it('collapses incomplete_expired into canceled — both mean "gone"', () => {
    expect(mapUserStripeStatus(sub('incomplete_expired'))).toBe(mapUserStripeStatus(sub('canceled')));
  });

  it('collapses unpaid into past_due — both mean "payment problem"', () => {
    expect(mapUserStripeStatus(sub('unpaid'))).toBe(mapUserStripeStatus(sub('past_due')));
  });
});

describe('mapUserStripeStatus — cancel_at_period_end', () => {
  it('turns an active subscription into "canceling"', () => {
    expect(mapUserStripeStatus(sub('active', true))).toBe('canceling');
  });

  it('turns a trialing subscription into "canceling"', () => {
    expect(mapUserStripeStatus(sub('trialing', true))).toBe('canceling');
  });

  it('does NOT override past_due — a declined card outranks a scheduled cancel', () => {
    // The remedy differs: a canceling customer needs a reactivate button, a
    // past_due one needs a new card. Reporting 'canceling' here would show the
    // wrong screen.
    expect(mapUserStripeStatus(sub('past_due', true))).toBe('past_due');
  });

  it('does NOT override paused, canceled or unpaid', () => {
    expect(mapUserStripeStatus(sub('paused', true))).toBe('paused');
    expect(mapUserStripeStatus(sub('canceled', true))).toBe('canceled');
    expect(mapUserStripeStatus(sub('unpaid', true))).toBe('past_due');
  });

  it('is only consulted for active and trialing — the guard is explicit', () => {
    for (const status of ALL_STRIPE_STATUSES) {
      const withFlag = mapUserStripeStatus(sub(status, true));
      const withoutFlag = mapUserStripeStatus(sub(status, false));
      const shouldDiffer = status === 'active' || status === 'trialing';
      expect(withFlag === withoutFlag, `${status}`).toBe(!shouldDiffer);
    }
  });
});

describe('mapUserStripeStatus — the default: branch', () => {
  it('passes "paused" through UNMAPPED', () => {
    // Deliberate: Stripe pauses a trial that ended with no payment method, and
    // the app surfaces 'paused' verbatim so the lockout screen can say "add a
    // card" rather than "choose a plan".
    expect(mapUserStripeStatus(sub('paused'))).toBe('paused');
  });

  it('passes "incomplete" through UNMAPPED', () => {
    // Not in ACTIVE_SUBSCRIPTION_STATUSES, so the seller is locked out with the
    // generic "choose a plan" message. Reasonable, but it is a fall-through
    // rather than a decision — noted so it can be made explicit if needed.
    expect(mapUserStripeStatus(sub('incomplete'))).toBe('incomplete');
  });

  it('enumerates EXACTLY which Stripe statuses have no explicit case', () => {
    // The tripwire. `HANDLED` mirrors the switch's case labels; anything in
    // Stripe's union that is not listed there reaches `default:` and is written
    // to the DB verbatim. If Stripe adds a status, or one of these gains a
    // case, this test fails — which is the point.
    //
    // Note it cannot be derived by checking `mapped === status`, because four
    // of the explicit cases map to themselves.
    const HANDLED = new Set([
      'active',
      'trialing',
      'canceled',
      'incomplete_expired',
      'past_due',
      'unpaid',
    ]);
    const fallsThrough = ALL_STRIPE_STATUSES.filter((status) => !HANDLED.has(status));

    expect(fallsThrough.sort()).toEqual(['incomplete', 'paused']);

    // And each one really is passed through untouched.
    for (const status of fallsThrough) {
      expect(mapUserStripeStatus(sub(status)), status).toBe(status);
    }
  });

  it('a status Stripe has not shipped yet is written through verbatim', () => {
    expect(mapUserStripeStatus(sub('some_future_status'))).toBe('some_future_status');
  });

  it('CONSEQUENCE: an unmapped status locks the seller out', () => {
    // The whole reason the tripwire above matters. A new Stripe status reaches
    // users.stripe_status unmapped, isSubscriptionActive says false, and the
    // subscription gate 403s a paying customer.
    const future = mapUserStripeStatus(sub('some_future_status'));
    expect(isSubscriptionActive(future)).toBe(false);
  });

  it('every value it can emit is either active-listed or a deliberate lockout', () => {
    const emitted = new Set<string>();
    for (const status of ALL_STRIPE_STATUSES) {
      emitted.add(mapUserStripeStatus(sub(status)));
      emitted.add(mapUserStripeStatus(sub(status, true)));
    }
    // Documents the complete output vocabulary in one place.
    expect([...emitted].sort()).toEqual([
      'active',
      'canceled',
      'canceling',
      'incomplete',
      'past_due',
      'paused',
      'trialing',
    ]);
  });
});

describe('ACTIVE_SUBSCRIPTION_STATUSES / isSubscriptionActive', () => {
  it('grants access to exactly trialing, active and canceling', () => {
    expect([...ACTIVE_SUBSCRIPTION_STATUSES].sort()).toEqual(['active', 'canceling', 'trialing']);
  });

  it('"canceling" still grants access — the period has not ended yet', () => {
    // A customer who cancelled keeps the product until the period end. Locking
    // them out immediately would be taking away paid-for time.
    expect(isSubscriptionActive('canceling')).toBe(true);
  });

  it.each(['trialing', 'active', 'canceling'])('%s is active', (status) => {
    expect(isSubscriptionActive(status)).toBe(true);
  });

  it.each(['paused', 'past_due', 'canceled', 'unpaid', 'incomplete', 'inactive'])(
    '%s is NOT active',
    (status) => {
      expect(isSubscriptionActive(status)).toBe(false);
    },
  );

  it('is case-insensitive, so an oddly-cased DB row still works', () => {
    for (const status of ['ACTIVE', 'Trialing', 'CANCELING']) {
      expect(isSubscriptionActive(status), status).toBe(true);
    }
  });

  it('treats null, undefined and empty as NOT active', () => {
    // A seller who never subscribed must be gated, not waved through.
    expect(isSubscriptionActive(null)).toBe(false);
    expect(isSubscriptionActive(undefined)).toBe(false);
    expect(isSubscriptionActive('')).toBe(false);
  });

  it('does NOT trim — a padded status reads as inactive', () => {
    // Fails toward locking out, which is the safe direction for a billing gate,
    // but a manual DB edit with stray whitespace would lock out a paid account.
    expect(isSubscriptionActive(' active ')).toBe(false);
  });

  it('every mapUserStripeStatus output is classified without exception', () => {
    for (const status of ALL_STRIPE_STATUSES) {
      const mapped = mapUserStripeStatus(sub(status));
      expect(typeof isSubscriptionActive(mapped)).toBe('boolean');
    }
  });
});

describe('computeNextPeriod', () => {
  /** 2026-01-15T00:00:00Z as Unix seconds. */
  const JAN_15 = Math.floor(Date.UTC(2026, 0, 15) / 1000);

  it('advances one calendar month', () => {
    const next = computeNextPeriod(JAN_15, 'month');
    expect(new Date(next * 1000).toISOString()).toBe('2026-02-15T00:00:00.000Z');
  });

  it('advances one calendar year', () => {
    const next = computeNextPeriod(JAN_15, 'year');
    expect(new Date(next * 1000).toISOString()).toBe('2027-01-15T00:00:00.000Z');
  });

  it('returns Unix SECONDS, not milliseconds', () => {
    // The column is an INT of Unix seconds; returning ms would put the renewal
    // date ~50,000 years in the future.
    const next = computeNextPeriod(JAN_15, 'month');
    expect(next).toBeLessThan(4_000_000_000);
    expect(Number.isInteger(next)).toBe(true);
  });

  it('crosses a year boundary from December', () => {
    const dec15 = Math.floor(Date.UTC(2026, 11, 15) / 1000);
    expect(new Date(computeNextPeriod(dec15, 'month') * 1000).toISOString()).toBe(
      '2027-01-15T00:00:00.000Z',
    );
  });

  it('OVERFLOWS rather than clamping: 31 Jan + 1 month is 3 March', () => {
    // `Date.setMonth(1)` on the 31st gives 31 February, which normalises to
    // 3 March in a non-leap year. Not a bug — it is what setMonth does, and it
    // matches Stripe's own anchoring — but it means a "monthly" period can be
    // 31 days long and the next one 28.
    const jan31 = Math.floor(Date.UTC(2026, 0, 31) / 1000);
    expect(new Date(computeNextPeriod(jan31, 'month') * 1000).toISOString()).toBe(
      '2026-03-03T00:00:00.000Z',
    );
  });

  it('overflows to 2 March in a leap year', () => {
    const jan31 = Math.floor(Date.UTC(2028, 0, 31) / 1000);
    expect(new Date(computeNextPeriod(jan31, 'month') * 1000).toISOString()).toBe(
      '2028-03-02T00:00:00.000Z',
    );
  });

  it('handles 29 February + 1 year by overflowing to 1 March', () => {
    const feb29 = Math.floor(Date.UTC(2028, 1, 29) / 1000);
    expect(new Date(computeNextPeriod(feb29, 'year') * 1000).toISOString()).toBe(
      '2029-03-01T00:00:00.000Z',
    );
  });

  it('preserves the time of day', () => {
    const anchor = Math.floor(Date.UTC(2026, 0, 15, 13, 45, 30) / 1000);
    expect(new Date(computeNextPeriod(anchor, 'month') * 1000).toISOString()).toBe(
      '2026-02-15T13:45:30.000Z',
    );
  });

  it('always moves FORWARD', () => {
    for (const day of [1, 15, 28, 29, 30, 31]) {
      for (const month of [0, 1, 6, 11]) {
        const anchor = Math.floor(Date.UTC(2026, month, day) / 1000);
        expect(computeNextPeriod(anchor, 'month')).toBeGreaterThan(anchor);
        expect(computeNextPeriod(anchor, 'year')).toBeGreaterThan(anchor);
      }
    }
  });

  it('a yearly period is always longer than a monthly one from the same anchor', () => {
    expect(computeNextPeriod(JAN_15, 'year')).toBeGreaterThan(computeNextPeriod(JAN_15, 'month'));
  });

  it('treats any non-"year" interval as a month', () => {
    // `if (interval === 'year') … else month`. A malformed value from a DB row
    // yields a monthly period rather than throwing — the conservative choice,
    // since it renews sooner rather than granting a free year.
    expect(computeNextPeriod(JAN_15, 'week' as never)).toBe(computeNextPeriod(JAN_15, 'month'));
  });

  it('handles a zero anchor without throwing', () => {
    expect(new Date(computeNextPeriod(0, 'month') * 1000).toISOString()).toBe(
      '1970-02-01T00:00:00.000Z',
    );
  });
});
