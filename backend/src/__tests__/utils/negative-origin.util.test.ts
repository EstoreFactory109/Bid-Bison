/**
 * Manage negatives "Added by": who added a negative (History), and the numbers a harvest rule
 * blocked it on (its "Negate ..." log row). That Mouse, Dec 2026: Autopilot blocked
 * "pokemon" / "pokémon cards" and the page could not say who or why.
 */
import { describe, expect, it } from 'vitest';
import {
  addedBySql,
  harvestWindow,
  isReviewTerm,
  originOf,
  parseAddedBy,
  parseNegateMetrics,
  triggerFor,
  type NegateLogRow,
  type NegativeCreatedEvent,
} from '../../utils/negative-origin.util.js';

const at = Date.UTC(2026, 11, 9, 6, 0, 0) / 1000; // Dec 9, 2026 06:00 UTC

const event = (o: Partial<NegativeCreatedEvent> = {}): NegativeCreatedEvent => ({
  id: 1, entity_type: 'negative_keyword', entity_id: '111', entity_label: 'pokemon',
  source: 'harvest', source_id: 42, source_name: null, created_at: at, ...o,
});

const log = (o: Partial<NegateLogRow> = {}): NegateLogRow => ({
  master_rule_id: 42, rule_id: 43, keyword_text: 'pokemon',
  display_change_text: 'Negate "pokemon" as NEGATIVE_EXACT (clicks=23 spend=£5.1 sales=£0)',
  campaign_name: 'Auto | Cards', created_at: at * 1000 + 2000, ...o,
});

const ctx = (o: Partial<Parameters<typeof originOf>[2]> = {}) => ({
  owned: new Set<number>([42]), ruleNames: new Map<number, string>([[42, 'Keyword harvesting (by Bid Bison AI)'], [7, 'My rule']]),
  logs: [log()], movedTo: new Map<number, { campaign_name: string | null }>(), ...o,
});

describe('parseAddedBy', () => {
  it('takes only the known filter values', () => {
    expect(parseAddedBy('autopilot')).toBe('autopilot');
    expect(parseAddedBy('AUTOPILOT_REVIEW')).toBe('autopilot_review');
    expect(parseAddedBy('')).toBeNull();
    expect(parseAddedBy('drop table')).toBeNull();
    expect(parseAddedBy(undefined)).toBeNull();
  });
});

describe('isReviewTerm', () => {
  it('flags one- and two-word terms only', () => {
    expect(isReviewTerm('pokemon')).toBe(true);
    expect(isReviewTerm('pokémon  cards')).toBe(true);
    expect(isReviewTerm('pokemon cards booster box')).toBe(false);
    expect(isReviewTerm('')).toBe(false);
  });
});

describe('parseNegateMetrics / harvestWindow', () => {
  it('reads clicks, spend and sales whatever the currency sign', () => {
    expect(parseNegateMetrics('Negate "x" as NEGATIVE_EXACT (clicks=23 spend=£5.1 sales=£0)')).toEqual({ clicks: 23, spend: 5.1, sales: 0 });
    expect(parseNegateMetrics('Negate ASIN "b0x" as negative product target (clicks=12 spend=A$3.25 sales=A$0)')).toEqual({ clicks: 12, spend: 3.25, sales: 0 });
    expect(parseNegateMetrics(null)).toEqual({ clicks: null, spend: null, sales: null });
  });

  it('is the 30 days ending the day before the run', () => {
    expect(harvestWindow(at * 1000)).toEqual({ from: '2026-11-09', to: '2026-12-08' });
  });
});

describe('triggerFor', () => {
  it('pairs the History row with its rule\'s log row of the same term and run', () => {
    expect(triggerFor(event(), [log()])).toEqual({
      clicks: 23, spend: 5.1, sales: 0, from: '2026-11-09', to: '2026-12-08', campaign_name: 'Auto | Cards',
    });
  });

  it('matches the sub-rule id too, and keeps accents apart', () => {
    expect(triggerFor(event({ source_id: 43 }), [log()])).not.toBeNull();
    expect(triggerFor(event({ entity_label: 'pokémon' }), [log()])).toBeNull();
  });

  it('ignores another rule, another run and a missing rule', () => {
    expect(triggerFor(event(), [log({ master_rule_id: 9, rule_id: 10 })])).toBeNull();
    expect(triggerFor(event(), [log({ created_at: (at + 3600) * 1000 })])).toBeNull();
    expect(triggerFor(event({ source_id: null }), [log()])).toBeNull();
  });
});

describe('originOf', () => {
  const kw = { entity: 'keyword', value: 'pokemon' };

  it('no History row = no record', () => {
    expect(originOf(kw, undefined, ctx())).toEqual({ source: null, source_name: null, added_at: null, trigger: null, moved_to: null, review: false });
  });

  it('Autopilot when it owns the rule, with the numbers and a Review flag on a short term', () => {
    const o = originOf(kw, event(), ctx());
    expect(o.source).toBe('autopilot');
    expect(o.source_name).toBe('Keyword harvesting (by Bid Bison AI)');
    expect(o.added_at).toBe(at);
    expect(o.trigger?.clicks).toBe(23);
    expect(o.review).toBe(true);
    expect(originOf({ entity: 'keyword', value: 'pokemon cards booster box' }, event(), ctx()).review).toBe(false);
    expect(originOf({ entity: 'target', value: 'b0h8st9hgx' }, event({ entity_type: 'negative_target' }), ctx()).review).toBe(false);
  });

  it('a moved selling term is not for review', () => {
    const o = originOf(kw, event(), ctx({ movedTo: new Map([[1, { campaign_name: 'Manual | Cards' }]]) }));
    expect(o.moved_to).toEqual({ campaign_name: 'Manual | Cards' });
    expect(o.review).toBe(false);
  });

  it('a seller\'s rule, a person and B Mate keep their own source', () => {
    expect(originOf(kw, event({ source: 'rule', source_id: 7 }), ctx())).toMatchObject({ source: 'rule', source_name: 'My rule', review: false });
    expect(originOf(kw, event({ source: 'you', source_id: null }), ctx()).source).toBe('you');
    expect(originOf(kw, event({ source: 'bmate', source_id: 99 }), ctx()).source).toBe('bmate');
  });
});

describe('addedBySql', () => {
  const cols = { entityType: `'negative_keyword'`, amazonId: 'n.amazon_id', isKeyword: '1 = 1', value: 'n.value' };

  it('Autopilot = source autopilot or one of its rules', () => {
    const f = addedBySql('autopilot', cols, 'MKT', [42, 43]);
    expect(f.sql).toContain('EXISTS (SELECT 1 FROM change_events ce');
    expect(f.sql).toContain(`ce.source = 'autopilot' OR (ce.source IN ('rule','harvest') AND ce.source_id IN (?,?))`);
    expect(f.params).toEqual(['MKT', 42, 43]);
  });

  it('Autopilot with no rules of its own reads source only', () => {
    const f = addedBySql('autopilot', cols, 'MKT', []);
    expect(f.sql).toContain(`ce.source = 'autopilot'`);
    expect(f.params).toEqual(['MKT']);
  });

  it('review adds the short-term test and leaves moved terms out', () => {
    const f = addedBySql('autopilot_review', cols, 'MKT', [42]);
    expect(f.sql).toContain('CHAR_LENGTH(TRIM(n.value))');
    expect(f.sql).toContain('NOT (ce.entity_type IN');
    expect(f.params).toEqual(['MKT', 42]);
  });

  it('rules exclude Autopilot\'s, and no record is NOT EXISTS', () => {
    const r = addedBySql('rule', cols, 'MKT', [42]);
    expect(r.sql).toContain('ce.source_id NOT IN (?)');
    expect(r.params).toEqual(['MKT', 42]);
    expect(addedBySql('unknown', cols, 'MKT', [42]).sql.startsWith('NOT EXISTS')).toBe(true);
    expect(addedBySql('team', cols, 'MKT', []).sql).toContain(`ce.source = 'bmate'`);
  });
});
