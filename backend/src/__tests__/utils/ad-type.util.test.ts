/**
 * Tests for ad-type.util — reading SB/SD strategy metadata out of the existing
 * `master_rule_data.description` column.
 *
 * WHY THE DEFAULTS ARE THE WHOLE POINT
 * This module exists specifically to avoid adding a `rule_management.ad_type`
 * column, because the rule-evaluation worker referencing a column that may not
 * yet exist on a tenant DB would silently halt SP rule evaluation for that
 * tenant until a migration ran. Every rule written before AI Strategies has an
 * empty or free-text description, so *every* unparseable input must resolve to
 * SPONSORED_PRODUCTS. A throw, a null, or an SB default here would break bid
 * automation for every legacy rule in production.
 */

import { describe, expect, it } from 'vitest';
import {
  parseStrategyAdType,
  parseStrategyLookbackDays,
  type RuleAdType,
} from '../../utils/ad-type.util.js';

describe('parseStrategyAdType — valid metadata', () => {
  const valid: RuleAdType[] = ['SPONSORED_PRODUCTS', 'SPONSORED_BRANDS', 'SPONSORED_DISPLAY'];

  it.each(valid)('reads %s out of the JSON blob', (adType) => {
    expect(parseStrategyAdType(JSON.stringify({ ad_type: adType }))).toBe(adType);
  });

  it('ignores other keys in the blob', () => {
    expect(
      parseStrategyAdType(JSON.stringify({ ad_type: 'SPONSORED_BRANDS', lookback_days: 60, preset: 'sb_grow' })),
    ).toBe('SPONSORED_BRANDS');
  });
});

describe('parseStrategyAdType — everything else is Sponsored Products', () => {
  const fallbacks: Array<[string, unknown]> = [
    ['an empty string (the legacy default)', ''],
    ['free-text prose (a hand-written custom rule)', 'Lower bids on the wasteful keywords'],
    ['null', null],
    ['undefined', undefined],
    ['a number', 42],
    ['an object rather than a JSON string', { ad_type: 'SPONSORED_BRANDS' }],
    ['an array', ['SPONSORED_BRANDS']],
    ['a boolean', true],
    ['malformed JSON', '{"ad_type": '],
    ['valid JSON that is not an object', '"SPONSORED_BRANDS"'],
    ['valid JSON null', 'null'],
    ['JSON with no ad_type key', '{"lookback_days":30}'],
    ['JSON with ad_type null', '{"ad_type":null}'],
    ['JSON with a numeric ad_type', '{"ad_type":2}'],
    ['an unrecognised ad_type', '{"ad_type":"SPONSORED_TV"}'],
    ['a lowercase ad_type — the allowlist is case-SENSITIVE', '{"ad_type":"sponsored_brands"}'],
    ['an ad_type with surrounding whitespace — not trimmed', '{"ad_type":" SPONSORED_BRANDS "}'],
  ];

  it.each(fallbacks)('%s → SPONSORED_PRODUCTS', (_label, input) => {
    expect(parseStrategyAdType(input)).toBe('SPONSORED_PRODUCTS');
  });

  it('never throws, for any input', () => {
    const hostile: unknown[] = [
      Symbol('x'), () => {}, new Map(), NaN, Number.POSITIVE_INFINITY,
      '{"ad_type":{"toString":1}}', '[]', '{', '}',
    ];
    for (const input of hostile) {
      expect(() => parseStrategyAdType(input)).not.toThrow();
      expect(parseStrategyAdType(input)).toBe('SPONSORED_PRODUCTS');
    }
  });

  it('only ever returns one of the three known ad types', () => {
    const inputs: unknown[] = ['', null, '{"ad_type":"X"}', '{"ad_type":"SPONSORED_DISPLAY"}'];
    for (const input of inputs) {
      expect(['SPONSORED_PRODUCTS', 'SPONSORED_BRANDS', 'SPONSORED_DISPLAY']).toContain(
        parseStrategyAdType(input),
      );
    }
  });
});

describe('parseStrategyLookbackDays — the [14, 90] clamp', () => {
  it('reads a valid in-range value', () => {
    expect(parseStrategyLookbackDays('{"lookback_days":60}')).toBe(60);
  });

  it('accepts both inclusive boundaries', () => {
    // 14 is Amazon's attribution-lag floor: a shorter window reads conversions
    // that have not landed yet as absent, so a good keyword looks wasteful.
    expect(parseStrategyLookbackDays('{"lookback_days":14}')).toBe(14);
    expect(parseStrategyLookbackDays('{"lookback_days":90}')).toBe(90);
  });

  it('rejects just outside either boundary and uses the fallback', () => {
    expect(parseStrategyLookbackDays('{"lookback_days":13}')).toBe(30);
    expect(parseStrategyLookbackDays('{"lookback_days":91}')).toBe(30);
  });

  it('truncates a fractional in-range value toward zero', () => {
    expect(parseStrategyLookbackDays('{"lookback_days":30.9}')).toBe(30);
    expect(parseStrategyLookbackDays('{"lookback_days":89.99}')).toBe(89);
  });

  it('a fractional value just below the floor is rejected BEFORE truncation', () => {
    // The range check runs on the untruncated number, so 13.99 fails `>= 14`
    // and never becomes 13. Order matters: truncating first would have let a
    // sub-14 window through as 13.
    expect(parseStrategyLookbackDays('{"lookback_days":13.99}')).toBe(30);
  });

  it('a fractional value just above the ceiling is likewise rejected, not truncated to 90', () => {
    expect(parseStrategyLookbackDays('{"lookback_days":90.5}')).toBe(30);
  });

  it('coerces a numeric string, since JSON from a TEXT column is not always typed', () => {
    expect(parseStrategyLookbackDays('{"lookback_days":"45"}')).toBe(45);
  });

  it('uses the fallback for values that coerce to NaN or non-finite numbers', () => {
    expect(parseStrategyLookbackDays('{"lookback_days":"abc"}')).toBe(30);
    expect(parseStrategyLookbackDays('{"lookback_days":null}')).toBe(30);
    expect(parseStrategyLookbackDays('{"lookback_days":true}')).toBe(30);
    expect(parseStrategyLookbackDays('{"lookback_days":[]}')).toBe(30);
  });

  it('GAP: `false` coerces to 0 and is rejected by the range check, not by a type check', () => {
    // Number(false) === 0, which fails `>= 14`. Right answer, wrong reason —
    // harmless today, worth knowing if the range ever includes 0.
    expect(parseStrategyLookbackDays('{"lookback_days":false}')).toBe(30);
  });

  it('honours a custom fallback', () => {
    expect(parseStrategyLookbackDays('', 45)).toBe(45);
    expect(parseStrategyLookbackDays('{"lookback_days":999}', 45)).toBe(45);
    expect(parseStrategyLookbackDays(null, 7)).toBe(7);
  });

  it('defaults to 30 for every non-string and unparseable input', () => {
    for (const input of ['', null, undefined, 42, {}, [], '{bad json', '"str"', 'null']) {
      expect(parseStrategyLookbackDays(input)).toBe(30);
    }
  });

  it('never throws, for any input', () => {
    for (const input of [Symbol('x'), () => {}, new Map(), NaN, '{']) {
      expect(() => parseStrategyLookbackDays(input)).not.toThrow();
    }
  });

  it('always returns an integer', () => {
    for (const input of ['{"lookback_days":30.9}', '{"lookback_days":14}', '', '{"lookback_days":"77.7"}']) {
      expect(Number.isInteger(parseStrategyLookbackDays(input))).toBe(true);
    }
  });
});

describe('the two parsers are independent', () => {
  it('a blob with only ad_type still yields the default lookback', () => {
    const blob = '{"ad_type":"SPONSORED_DISPLAY"}';
    expect(parseStrategyAdType(blob)).toBe('SPONSORED_DISPLAY');
    expect(parseStrategyLookbackDays(blob)).toBe(30);
  });

  it('a blob with only lookback_days still yields the default ad type', () => {
    const blob = '{"lookback_days":60}';
    expect(parseStrategyAdType(blob)).toBe('SPONSORED_PRODUCTS');
    expect(parseStrategyLookbackDays(blob)).toBe(60);
  });

  it('an invalid ad_type does not invalidate a valid lookback in the same blob', () => {
    const blob = '{"ad_type":"BOGUS","lookback_days":45}';
    expect(parseStrategyAdType(blob)).toBe('SPONSORED_PRODUCTS');
    expect(parseStrategyLookbackDays(blob)).toBe(45);
  });
});
