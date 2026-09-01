/**
 * Tests for the scope and shape normalisation in keyword-harvesting.worker.
 *
 * WHAT HARVESTING DOES, AND WHY SCOPE MATTERS
 * The worker reads search-term reports and CREATES new keywords in the user's
 * campaigns. Unlike a bid change, a created keyword cannot be un-created by
 * re-running the rule — it has to be found and deleted by hand. So a scope
 * resolved too widely does durable damage, and `normalizeScope` is what decides
 * that scope.
 *
 * `toStringArray` CARRIES THE MULTI-SELECT MIGRATION
 * Match type used to be a single scalar string; it became a JSON array when
 * multi-select shipped. Both shapes are still in the database. The critical
 * behaviour is that a JSON.parse FAILURE means "this is an old scalar value" and
 * wraps it — it must never be dropped, because an empty match-type list would
 * change which search terms qualify for harvesting.
 *
 * Note `safeJson` in this worker differs from the one in
 * rule-evaluation.worker: it guards with `if (!v)` rather than an explicit
 * null/undefined check, so `0`, `''` and `false` also take the fallback. The
 * consequences are pinned below.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  coerceCriteria,
  lookback,
  normalizeCampaignIds,
  normalizeScope,
  toStringArray,
} from '../../workers/keyword-harvesting.worker.js';
import { lookbackRange } from '../../workers/rule-evaluation.worker.js';
import { evaluateAllConditions } from '../../utils/condition-evaluator.util.js';
import type { RuleCondition } from '../../types/advertising.types.js';

describe('lookback', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-15T10:30:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('ends yesterday and spans `days` days inclusively', () => {
    expect(lookback(30)).toEqual({ start: '2026-08-16', end: '2026-09-14' });
  });

  it('defaults to 30 days', () => {
    expect(lookback()).toEqual(lookback(30));
  });

  it('a 1-day window is a single day', () => {
    expect(lookback(1)).toEqual({ start: '2026-09-14', end: '2026-09-14' });
  });

  it.each([1, 7, 14, 30, 90])('a %d-day window really spans %d days', (n) => {
    const { start, end } = lookback(n);
    const days =
      (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000 + 1;
    expect(days).toBe(n);
  });

  it('agrees exactly with rule-evaluation lookbackRange at delayDays 0', () => {
    // The two workers compute the same window with separate implementations. If
    // they ever diverge, a harvesting rule and a bid rule configured for "last
    // 30 days" would read different data, and a keyword could be harvested on
    // evidence a bid rule never saw.
    for (const days of [1, 7, 14, 30, 60, 90]) {
      expect(lookback(days), `days=${days}`).toEqual(lookbackRange(days, 0));
    }
  });

  it('has NO delay offset — harvesting always reads up to yesterday', () => {
    // Deliberate asymmetry with rule-evaluation, whose scheduled sweep delays by
    // a day for attribution lag (`lookbackRange(days, delayDays)`). This one
    // takes only `days`, so harvesting CAN act on a search term whose
    // conversions are still landing — and a harvested keyword cannot be
    // un-created by re-running the rule. Documented, not fixed.
    expect(lookback(30).end).toBe('2026-09-14');

    // The signature difference, asserted structurally: rule-evaluation's
    // equivalent accepts a second argument that shifts the window; this one has
    // no such parameter, so the two cannot be swapped for one another.
    expect(lookbackRange(30, 1)).not.toEqual(lookback(30));
    expect(lookbackRange(30, 0)).toEqual(lookback(30));
  });

  it('crosses month and year boundaries correctly', () => {
    vi.setSystemTime(new Date('2026-01-03T10:00:00Z'));
    expect(lookback(7)).toEqual({ start: '2025-12-27', end: '2026-01-02' });
  });

  it('always returns YYYY-MM-DD, ordered', () => {
    for (const days of [1, 30, 365]) {
      const { start, end } = lookback(days);
      expect(start).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(end).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(start <= end).toBe(true);
    }
  });
});

describe('toStringArray — the multi-select migration', () => {
  it('passes an array through, coercing each element to a string', () => {
    expect(toStringArray(['EXACT', 'PHRASE'])).toEqual(['EXACT', 'PHRASE']);
    expect(toStringArray([1, 2])).toEqual(['1', '2']);
  });

  it('parses a JSON-stringified array — the post-multi-select shape', () => {
    expect(toStringArray('["EXACT","PHRASE"]')).toEqual(['EXACT', 'PHRASE']);
  });

  it('WRAPS a legacy scalar string rather than dropping it', () => {
    // The migration guarantee. 'EXACT' is not valid JSON, so JSON.parse throws —
    // and the catch must fall through to `[v]`, not to `[]`. An empty match-type
    // list changes which search terms qualify, so dropping it would silently
    // alter what a pre-existing rule harvests.
    expect(toStringArray('EXACT')).toEqual(['EXACT']);
    expect(toStringArray('BROAD')).toEqual(['BROAD']);
  });

  it('wraps a non-array JSON value rather than unwrapping it', () => {
    // '"EXACT"' parses to the string EXACT, which is not an array — so it takes
    // the same `[v]` path, preserving the ORIGINAL raw string.
    expect(toStringArray('"EXACT"')).toEqual(['"EXACT"']);
    expect(toStringArray('42')).toEqual(['42']);
    expect(toStringArray('{"a":1}')).toEqual(['{"a":1}']);
  });

  it('returns an empty array only for genuinely absent values', () => {
    expect(toStringArray(null)).toEqual([]);
    expect(toStringArray(undefined)).toEqual([]);
    expect(toStringArray('')).toEqual([]);
  });

  it('an EMPTY JSON array yields an empty list', () => {
    expect(toStringArray('[]')).toEqual([]);
  });

  it('coerces a non-string, non-array scalar', () => {
    expect(toStringArray(42)).toEqual(['42']);
    expect(toStringArray(true)).toEqual(['true']);
  });

  it('preserves order and duplicates', () => {
    // Duplicates are the caller's problem; this function must not silently
    // dedupe, or a rule's stored config would not round-trip.
    expect(toStringArray('["EXACT","PHRASE","EXACT"]')).toEqual(['EXACT', 'PHRASE', 'EXACT']);
  });

  it('never throws, for any input', () => {
    for (const v of [Symbol('x'), () => {}, new Map(), NaN, {}, [[]]]) {
      expect(() => toStringArray(v)).not.toThrow();
    }
  });

  it('always returns an array of strings', () => {
    for (const v of ['EXACT', '["A","B"]', null, 42, [1, null], '[]']) {
      const out = toStringArray(v);
      expect(Array.isArray(out)).toBe(true);
      for (const el of out) expect(typeof el).toBe('string');
    }
  });

  it('stringifies a null INSIDE an array to "null" — same class as the portfolio gap', () => {
    // `.map(String)` with no nullish hop, so a null element survives as 'null'.
    // Mirrors the portfolio_ids gap in rule-evaluation.worker.
    expect(toStringArray([null, 'EXACT'])).toEqual(['null', 'EXACT']);
    expect(toStringArray('[null,"EXACT"]')).toEqual(['null', 'EXACT']);
  });
});

describe('coerceCriteria', () => {
  it('coerces each threshold to a number', () => {
    expect(coerceCriteria('[{"attribute":"clicks","operator":">=","value":"20"}]')).toEqual([
      { attribute: 'clicks', operator: '>=', value: 20 },
    ]);
  });

  it('coerces the "0" case, which strict equality breaks on', () => {
    const out = coerceCriteria('[{"attribute":"unit_ordered","operator":"=","value":"0"}]');
    expect((out[0] as { value: unknown }).value).toBe(0);
  });

  it('the coerced criteria EVALUATE where the raw ones would not', () => {
    const raw = [{ attribute: 'unit_ordered', operator: '=', value: '0' }] as unknown as RuleCondition[];
    const coerced = coerceCriteria(JSON.stringify(raw)) as RuleCondition[];

    expect(evaluateAllConditions({ orders: 0 }, raw).passed).toBe(false);
    expect(evaluateAllConditions({ orders: 0 }, coerced).passed).toBe(true);
  });

  it('accepts an already-parsed array', () => {
    expect(coerceCriteria([{ attribute: 'clicks', operator: '>=', value: '20' }])).toEqual([
      { attribute: 'clicks', operator: '>=', value: 20 },
    ]);
  });

  it('preserves every other field on each condition', () => {
    expect(coerceCriteria('[{"attribute":"acos","operator":">","value":"40","note":"keep"}]')).toEqual([
      { attribute: 'acos', operator: '>', value: 40, note: 'keep' },
    ]);
  });

  it('returns [] for absent, empty and malformed input', () => {
    for (const raw of [null, undefined, '', '[]', '{not json', '{}', '"str"', '42']) {
      // A non-array JSON value falls to the `!Array.isArray` guard.
      expect(coerceCriteria(raw), String(raw)).toEqual([]);
    }
  });

  it('an unparseable threshold becomes NaN, failing CLOSED', () => {
    const out = coerceCriteria('[{"attribute":"acos","operator":">","value":"abc"}]') as RuleCondition[];
    expect(Number.isNaN((out[0] as { value: number }).value)).toBe(true);
    // A NaN threshold means the condition never passes — so a corrupt rule
    // harvests nothing rather than harvesting everything.
    expect(evaluateAllConditions({ acos: 999 }, out).passed).toBe(false);
  });

  it('tolerates a null condition inside the array', () => {
    expect(coerceCriteria('[null]')).toEqual([{ value: Number.NaN }]);
  });

  it('never throws, for any input', () => {
    for (const raw of [Symbol('x'), () => {}, new Map(), NaN, 0, false]) {
      expect(() => coerceCriteria(raw)).not.toThrow();
    }
  });
});

describe('normalizeScope — form shape', () => {
  it('lifts nested campaigns into a campaign_list map', () => {
    const { campaignList } = normalizeScope({
      filtered_by: JSON.stringify({
        campaign_list: [
          { campaign_id: '111', campaign_name: 'Alpha' },
          { campaign_id: '222', campaign_name: 'Beta' },
        ],
      }),
    });
    expect(campaignList).toEqual({ '111': 'Alpha', '222': 'Beta' });
  });

  it('reads a single-select match type as a one-element array', () => {
    const { matchTypes } = normalizeScope({
      filtered_by: JSON.stringify({ keyword_match_type: 'EXACT', campaign_list: [] }),
    });
    expect(matchTypes).toEqual(['EXACT']);
  });

  it('reads a multi-select match type as a multi-element array', () => {
    const { matchTypes } = normalizeScope({
      filtered_by: JSON.stringify({ keyword_match_type: '["EXACT","PHRASE"]', campaign_list: [] }),
    });
    expect(matchTypes).toEqual(['EXACT', 'PHRASE']);
  });

  it('reads a match type stored as a real array', () => {
    const { matchTypes } = normalizeScope({
      filtered_by: { keyword_match_type: ['EXACT', 'BROAD'], campaign_list: [] },
    });
    expect(matchTypes).toEqual(['EXACT', 'BROAD']);
  });

  it('coerces numeric campaign ids to string keys', () => {
    const { campaignList } = normalizeScope({
      filtered_by: JSON.stringify({ campaign_list: [{ campaign_id: 111, campaign_name: 'Alpha' }] }),
    });
    expect(campaignList).toEqual({ '111': 'Alpha' });
  });

  it('keeps an id whose name is missing', () => {
    const { campaignList } = normalizeScope({
      filtered_by: JSON.stringify({ campaign_list: [{ campaign_id: '111' }] }),
    });
    expect(campaignList).toEqual({ '111': '' });
  });

  it('SKIPS an entry with no campaign_id', () => {
    // A keyword created into the wrong (or every) campaign cannot be undone by
    // re-running, so an idless entry must not widen the scope.
    const { campaignList } = normalizeScope({
      filtered_by: JSON.stringify({
        campaign_list: [{ campaign_name: 'no id' }, { campaign_id: '', campaign_name: 'blank' }, { campaign_id: '1', campaign_name: 'ok' }],
      }),
    });
    expect(campaignList).toEqual({ '1': 'ok' });
  });

  it('does NOT overwrite an existing campaign_list when the nested list is empty', () => {
    const { campaignList } = normalizeScope({
      campaign_list: '{"999":"Existing"}',
      filtered_by: JSON.stringify({ campaign_list: [], keyword_match_type: 'EXACT' }),
    });
    expect(campaignList).toEqual({ '999': 'Existing' });
  });

  it('still reads the match type when the nested campaign list is empty', () => {
    const { matchTypes } = normalizeScope({
      campaign_list: '{"999":"Existing"}',
      filtered_by: JSON.stringify({ campaign_list: [], keyword_match_type: 'PHRASE' }),
    });
    expect(matchTypes).toEqual(['PHRASE']);
  });
});

describe('normalizeScope — canonical shape', () => {
  it('collects EVERY match_type entry, not just the first', () => {
    // Deliberately not `.find` — if more than one match_type is ever stored
    // this way, taking only the first would narrow the harvest silently.
    const { matchTypes } = normalizeScope({
      filtered_by: [
        { field: 'match_type', value: 'EXACT' },
        { field: 'match_type', value: 'PHRASE' },
      ],
    });
    expect(matchTypes).toEqual(['EXACT', 'PHRASE']);
  });

  it('ignores non-match_type filter entries', () => {
    const { matchTypes } = normalizeScope({
      filtered_by: [
        { field: 'campaign_state', value: 'ENABLED' },
        { field: 'match_type', value: 'EXACT' },
      ],
    });
    expect(matchTypes).toEqual(['EXACT']);
  });

  it('reads campaign_list from its own column when filtered_by is canonical', () => {
    const { campaignList } = normalizeScope({
      campaign_list: '{"111":"Alpha"}',
      filtered_by: [{ field: 'match_type', value: 'EXACT' }],
    });
    expect(campaignList).toEqual({ '111': 'Alpha' });
  });

  it('yields no match types for an empty canonical array', () => {
    expect(normalizeScope({ filtered_by: [] }).matchTypes).toEqual([]);
  });
});

describe('normalizeScope — defaults and degradation', () => {
  it('returns an empty scope when nothing is configured', () => {
    expect(normalizeScope({})).toEqual({ campaignList: {}, matchTypes: [] });
  });

  it('reads campaign_list alone when filtered_by is absent', () => {
    expect(normalizeScope({ campaign_list: '{"111":"Alpha"}' })).toEqual({
      campaignList: { '111': 'Alpha' },
      matchTypes: [],
    });
  });

  it('degrades to an empty campaign list for malformed campaign_list JSON', () => {
    // An empty list is the safe direction here: the caller treats it as
    // "nothing to harvest into", so a corrupt column cannot widen the scope.
    expect(normalizeScope({ campaign_list: '{truncated' }).campaignList).toEqual({});
  });

  it('degrades to no match types for malformed filtered_by JSON', () => {
    expect(normalizeScope({ filtered_by: '{truncated' }).matchTypes).toEqual([]);
  });

  it('accepts an already-parsed filtered_by object', () => {
    expect(
      normalizeScope({
        filtered_by: { campaign_list: [{ campaign_id: '1', campaign_name: 'A' }], keyword_match_type: 'EXACT' },
      }),
    ).toEqual({ campaignList: { '1': 'A' }, matchTypes: ['EXACT'] });
  });

  it('GAP: this worker\'s safeJson also falls back for 0, "" and false', () => {
    // `if (!v) return fb` rather than an explicit nullish check — unlike
    // rule-evaluation.worker's version, which only falls back for null and
    // undefined. Harmless for these columns (a campaign_list of 0 is nonsense
    // either way), but the two helpers are NOT interchangeable.
    for (const campaign_list of [0, '', false]) {
      expect(normalizeScope({ campaign_list }).campaignList, String(campaign_list)).toEqual({});
    }
  });

  it('never throws for malformed values that are not a nullish array element', () => {
    const hostile: Array<[string, Record<string, unknown>]> = [
      ['filtered_by: Symbol', { filtered_by: Symbol('x') }],
      ['filtered_by: function', { filtered_by: () => {} }],
      ['campaign_list: Map', { campaign_list: new Map() }],
      ['nested campaign_list not an array', { filtered_by: '{"campaign_list":"not-an-array"}' }],
      ['nested campaign_list of nulls', { filtered_by: '{"campaign_list":[null,null]}' }],
      ['canonical array of strings', { filtered_by: ['str'] }],
      ['canonical empty array', { filtered_by: [] }],
    ];
    for (const [label, sub] of hostile) {
      expect(() => normalizeScope(sub), label).not.toThrow();
    }
  });

  it('a NULLISH element in a canonical filtered_by degrades instead of throwing', () => {
    // REGRESSION GUARD. The canonical branch used to do
    // `.filter(f => f.field === 'match_type')` with no guard, so a null or
    // undefined element dereferenced `.field` and threw a TypeError — aborting
    // the whole harvesting run for that rule instead of degrading to
    // "no match-type filter".
    //
    // Reachable from a corrupt `filtered_by` TEXT column, and from
    // JSON.stringify turning a sparse or undefined-holding array into `[null]`
    // before it is stored. The FORM branch always handled this correctly via
    // `c?.[...]`; the canonical branch now matches it.
    for (const filtered_by of [[null], [undefined], [null, undefined]]) {
      expect(() => normalizeScope({ filtered_by })).not.toThrow();
      expect(normalizeScope({ filtered_by }).matchTypes).toEqual([]);
    }
  });

  it('a nullish element does not discard the VALID entries beside it', () => {
    // The point of degrading rather than throwing: one corrupt element must not
    // silently narrow the harvest by dropping the real match types too.
    const { matchTypes } = normalizeScope({
      filtered_by: [null, { field: 'match_type', value: 'EXACT' }, undefined, { field: 'match_type', value: 'PHRASE' }],
    });
    expect(matchTypes).toEqual(['EXACT', 'PHRASE']);
  });

  it('drops a match_type entry whose VALUE is nullish or empty', () => {
    // `String(f?.value ?? '')` then `.filter(Boolean)`. An entry with no value
    // would otherwise put `undefined` (or the string 'undefined') into the
    // match-type list, which no search term can match.
    const { matchTypes } = normalizeScope({
      filtered_by: [
        { field: 'match_type', value: null },
        { field: 'match_type', value: '' },
        { field: 'match_type', value: 'EXACT' },
      ],
    });
    expect(matchTypes).toEqual(['EXACT']);
  });

  it('always returns both keys with the right types', () => {
    for (const sub of [{}, { campaign_list: '{bad' }, { filtered_by: [] }, { filtered_by: '{}' }]) {
      const out = normalizeScope(sub);
      expect(typeof out.campaignList).toBe('object');
      expect(Array.isArray(out.matchTypes)).toBe(true);
    }
  });
});

describe('normalizeCampaignIds', () => {
  it('reads a plain string array', () => {
    expect(normalizeCampaignIds('["111","222"]')).toEqual(['111', '222']);
  });

  it('reads an array of { campaign_id } objects', () => {
    expect(
      normalizeCampaignIds('[{"campaign_id":"111"},{"campaign_id":"222"}]'),
    ).toEqual(['111', '222']);
  });

  it('handles a MIXED array of strings and objects', () => {
    expect(normalizeCampaignIds(['111', { campaign_id: '222' }])).toEqual(['111', '222']);
  });

  it('coerces numeric ids to strings', () => {
    expect(normalizeCampaignIds([111, { campaign_id: 222 }])).toEqual(['111', '222']);
  });

  it('TRIMS surrounding whitespace', () => {
    expect(normalizeCampaignIds([' 111 ', { campaign_id: '\t222\n' }])).toEqual(['111', '222']);
  });

  it('drops null, undefined and empty entries — the `?? ""` hop', () => {
    // Contrast the portfolio_ids path in rule-evaluation.worker, which lacks
    // this hop and turns a null into the string 'null'. This one is correct.
    expect(normalizeCampaignIds([null, undefined, '', '  ', '111'])).toEqual(['111']);
  });

  it('drops an object with no campaign_id', () => {
    expect(normalizeCampaignIds([{ campaign_name: 'no id' }, { campaign_id: '111' }])).toEqual(['111']);
  });

  it('drops an object whose campaign_id is null or empty', () => {
    expect(
      normalizeCampaignIds([{ campaign_id: null }, { campaign_id: '' }, { campaign_id: '111' }]),
    ).toEqual(['111']);
  });

  it('returns [] for absent, empty and malformed input', () => {
    for (const raw of [null, undefined, '', '[]', '{not json', '{}', '"str"', 42]) {
      expect(normalizeCampaignIds(raw), String(raw)).toEqual([]);
    }
  });

  it('preserves order and duplicates', () => {
    expect(normalizeCampaignIds(['111', '222', '111'])).toEqual(['111', '222', '111']);
  });

  it('handles a large list without blowing up', () => {
    const ids = Array.from({ length: 5_102 }, (_, i) => String(i + 1));
    expect(normalizeCampaignIds(ids)).toHaveLength(5_102);
  });

  it('never throws, for any input', () => {
    for (const raw of [Symbol('x'), () => {}, new Map(), NaN, [Symbol('y')], [() => {}]]) {
      expect(() => normalizeCampaignIds(raw)).not.toThrow();
    }
  });

  it('always returns an array of non-empty trimmed strings', () => {
    const out = normalizeCampaignIds([' 1 ', null, { campaign_id: 2 }, '', '3']);
    for (const id of out) {
      expect(typeof id).toBe('string');
      expect(id).toBe(id.trim());
      expect(id.length).toBeGreaterThan(0);
    }
  });
});

describe('drift: the two workers\' campaign-id normalisers', () => {
  it('DISAGREE on a null element, and harvesting is the correct one', () => {
    // Same input class, two implementations, two answers:
    //   keyword-harvesting normalizeCampaignIds → drops it  (String(v ?? ''))
    //   rule-evaluation portfolio_ids           → keeps 'null' (String(v))
    // Pinned as a drift tripwire: if the rule-evaluation side is fixed, its own
    // GAP test fails and this comment should be updated.
    expect(normalizeCampaignIds([null, '111'])).toEqual(['111']);
  });

  it('agree on every well-formed input', () => {
    // The reassuring half: the divergence is confined to nullish elements.
    for (const ids of [['111', '222'], [111, 222], [' 111 ']]) {
      expect(normalizeCampaignIds(ids)).toEqual(ids.map((v) => String(v).trim()));
    }
  });
});
