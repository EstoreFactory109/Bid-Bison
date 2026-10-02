/**
 * Merge-field formatting (spec section 9) and the "zero holds the email" rule.
 * An email that says "your audit found $0" is worse than no email, so the
 * positive* formatters return null — which holds the email — for anything that
 * would print as zero.
 */

import { describe, expect, it } from 'vitest';
import {
  describeChange,
  formatChange,
  percentChange,
  formatCount,
  formatDayMonth,
  formatMoney,
  formatPercent,
  positiveCount,
  positiveMoney,
  positivePercent,
} from '../../utils/lifecycle-format.util.js';

describe('lifecycle formatting', () => {
  it('formats money in the marketplace currency with no decimals', () => {
    expect(formatMoney(2340.4, 'USD')).toBe('$2,340');
    expect(formatMoney(1999.6, 'GBP')).toBe('£2,000');
    expect(formatMoney(512, 'EUR')).toBe('€512');
    expect(formatMoney(15000, 'INR')).toBe('₹15,000');
  });

  it('formats percentages with one decimal and counts with separators', () => {
    expect(formatPercent(31.24)).toBe('31.2%');
    expect(formatPercent(3)).toBe('3.0%');
    expect(formatCount(1234)).toBe('1,234');
  });

  it('formats dates as "14 Oct" in the user\'s zone', () => {
    const lateUtc = Date.parse('2026-10-14T23:30:00Z') / 1000;
    expect(formatDayMonth(lateUtc, 'UTC')).toBe('14 Oct');
    expect(formatDayMonth(lateUtc, 'Asia/Kolkata')).toBe('15 Oct');
  });

  it('returns null — hold the email — for zero, negative, missing, or what rounds to zero', () => {
    for (const v of [0, -5, 0.4, null, undefined, NaN, '12']) {
      expect(positiveMoney(v, 'USD'), String(v)).toBeNull();
      expect(positiveCount(v), String(v)).toBeNull();
    }
    expect(positiveMoney(40, null)).toBeNull(); // no currency, no money
    expect(positivePercent(0)).toBeNull();
    expect(positiveMoney(0.6, 'USD')).toBe('$1');
    expect(positiveCount(47)).toBe('47');
  });
});

describe('week-on-week changes', () => {
  it('shows an arrow and a whole percent, or a dash with nothing to compare', () => {
    expect(formatChange(6.2)).toBe('▲ 6%');
    expect(formatChange(-3.4)).toBe('▼ 3%');
    expect(formatChange(0.2)).toBe('0%');
    expect(formatChange(null)).toBe('—');
  });

  it('describes a change in words', () => {
    expect(describeChange(12.4)).toBe('rose 12%');
    expect(describeChange(-8)).toBe('fell 8%');
    expect(describeChange(0)).toBe('held steady');
    expect(describeChange(null)).toBeNull();
  });

  it('computes relative change, refusing a zero baseline', () => {
    expect(percentChange(200, 250)).toBe(25);
    expect(percentChange(0, 250)).toBeNull();
    expect(percentChange(null, 5)).toBeNull();
  });
});

