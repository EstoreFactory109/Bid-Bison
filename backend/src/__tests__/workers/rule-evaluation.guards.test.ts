/**
 * Tests for the guards and shape-normalisation in rule-evaluation.worker.
 *
 * `shouldSkipUnscoped` IS THE MOST IMPORTANT FUNCTION IN THIS FILE
 * For entity-scoped rules the campaign filter is applied ONLY when campaignIds
 * is non-empty. So an empty list does not mean "no campaigns" — it means the
 * WHERE clause is omitted and the rule runs against the entire marketplace.
 * A rule the user scoped to three campaigns would then re-bid every keyword in
 * the account, in one run, with no way to undo it.
 *
 * The guard also distinguishes two indistinguishable-looking cases:
 *   - a raw JSON STRING that parsed to nothing → likely a TRUNCATED TEXT column
 *     (the campaign_list column is TEXT, and `chunkCampaignMap` exists precisely
 *     because MySQL truncates silently), logged at ERROR
 *   - an already-normalised empty object → a legitimately empty selection,
 *     logged at INFO
 * Both skip. The log level is the whole point: one is data corruption that needs
 * investigating, the other is normal.
 *
 * `normalizeFormSubRule` translates the Rule Book form's shape into what the
 * engine reads. Its most consequential job is coercing criteria thresholds from
 * strings to numbers — the engine compares with `===`, so `0 === "0"` is false
 * and an un-coerced rule silently never fires.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GIVE_UP_AFTER_FAILED_DAYS,
  buildResultMap,
  isTargetingClause,
  normalizeAsinList,
  normalizeFormSubRule,
  shouldSkipUnscoped,
  stateActionOf,
} from '../../workers/rule-evaluation.worker.js';
import { logger } from '../../utils/logger.js';
import { evaluateAllConditions } from '../../utils/condition-evaluator.util.js';
import type { RuleCondition } from '../../types/advertising.types.js';

beforeEach(() => {
  vi.mocked(logger.error).mockClear();
  vi.mocked(logger.info).mockClear();
});

const messagesFrom = (spy: ReturnType<typeof vi.mocked<typeof logger.error>>) =>
  spy.mock.calls.map((c) => String(c[0])).join('\n');

describe('shouldSkipUnscoped, the marketplace-wide-apply guard', () => {
  it('does NOT skip when the rule has campaigns', () => {
    expect(shouldSkipUnscoped({ campaign_list: '{"1":"Alpha"}' }, ['1'], 42)).toBe(false);
  });

  it('does not skip for a single campaign', () => {
    expect(shouldSkipUnscoped({}, ['1'], 42)).toBe(false);
  });

  it('does not skip for many campaigns', () => {
    const ids = Array.from({ length: 5000 }, (_, i) => String(i));
    expect(shouldSkipUnscoped({}, ids, 42)).toBe(false);
  });

  it('SKIPS when campaignIds is empty, the whole point of the guard', () => {
    // Without this, executeBidRule omits the campaign filter and re-bids every
    // keyword in the marketplace.
    expect(shouldSkipUnscoped({ campaign_list: '{}' }, [], 42)).toBe(true);
  });

  it('logs at ERROR when a raw JSON STRING was present but parsed empty', () => {
    // The truncated-TEXT-column case: the column held data, so something ate it.
    const raw = '{"1":"Alpha","2":"Beta"';   // truncated mid-JSON
    expect(shouldSkipUnscoped({ campaign_list: raw }, [], 42)).toBe(true);

    const logged = messagesFrom(vi.mocked(logger.error));
    expect(logged).toContain('rule=42');
    expect(logged).toContain('truncated');
    expect(logged).toContain(`len=${raw.length}`);
    expect(vi.mocked(logger.info)).not.toHaveBeenCalled();
  });

  it('names the rule id in the error, so the row can be found', () => {
    shouldSkipUnscoped({ campaign_list: '{"1":"A"' }, [], 907);
    expect(messagesFrom(vi.mocked(logger.error))).toContain('rule=907');
  });

  it('warns about a marketplace-wide apply in the error text', () => {
    shouldSkipUnscoped({ campaign_list: '{"1":"A"' }, [], 42);
    expect(messagesFrom(vi.mocked(logger.error))).toContain('marketplace-wide');
  });

  it('logs at INFO, not ERROR, for a legitimately empty "{}"', () => {
    // A normalised custom rule with no selection. Not corruption; must not page
    // anyone.
    expect(shouldSkipUnscoped({ campaign_list: '{}' }, [], 42)).toBe(true);
    expect(vi.mocked(logger.error)).not.toHaveBeenCalled();
    expect(messagesFrom(vi.mocked(logger.info))).toContain('no campaigns');
  });

  it('logs at INFO for an empty "[]"', () => {
    expect(shouldSkipUnscoped({ campaign_list: '[]' }, [], 42)).toBe(true);
    expect(vi.mocked(logger.error)).not.toHaveBeenCalled();
  });

  it('logs at INFO for a whitespace-only campaign_list', () => {
    // `.trim()` before the comparison, so padding does not look like data.
    expect(shouldSkipUnscoped({ campaign_list: '   ' }, [], 42)).toBe(true);
    expect(vi.mocked(logger.error)).not.toHaveBeenCalled();
  });

  it('logs at INFO when campaign_list is absent entirely', () => {
    expect(shouldSkipUnscoped({}, [], 42)).toBe(true);
    expect(vi.mocked(logger.error)).not.toHaveBeenCalled();
  });

  it('logs at INFO when campaign_list is an already-parsed OBJECT', () => {
    // `typeof raw === 'string'` gates the truncation check. A normalised rule
    // has an object here, and an empty object is a real empty selection — the
    // scary error would be wrong.
    expect(shouldSkipUnscoped({ campaign_list: {} }, [], 42)).toBe(true);
    expect(vi.mocked(logger.error)).not.toHaveBeenCalled();
    expect(vi.mocked(logger.info)).toHaveBeenCalled();
  });

  it('logs at INFO for a non-string, non-empty object too', () => {
    // An object that somehow had keys but yielded no ids — still not the
    // truncation signature, because truncation is only detectable on a string.
    expect(shouldSkipUnscoped({ campaign_list: { '': 'blank id' } }, [], 42)).toBe(true);
    expect(vi.mocked(logger.error)).not.toHaveBeenCalled();
  });

  it('ALWAYS skips on an empty list, whatever the log level', () => {
    // The safety property is independent of the diagnostics. Every empty-list
    // case must return true.
    const variants: unknown[] = [
      undefined, null, '', '   ', '{}', '[]', {}, [], '{"1":"A"', 'garbage', 0, false,
    ];
    for (const campaign_list of variants) {
      expect(shouldSkipUnscoped({ campaign_list }, [], 42), JSON.stringify(campaign_list)).toBe(true);
    }
  });

  it('never throws, for any campaign_list shape', () => {
    for (const campaign_list of [Symbol('x'), () => {}, new Map(), NaN]) {
      expect(() => shouldSkipUnscoped({ campaign_list }, [], 42)).not.toThrow();
    }
  });

  it('ignores campaign_list entirely when campaignIds is non-empty', () => {
    // Short-circuits before reading the column, so a corrupt string cannot
    // block a rule that already resolved its ids.
    expect(shouldSkipUnscoped({ campaign_list: '{"1":"A"' }, ['1'], 42)).toBe(false);
    expect(vi.mocked(logger.error)).not.toHaveBeenCalled();
    expect(vi.mocked(logger.info)).not.toHaveBeenCalled();
  });
});

describe('GIVE_UP_AFTER_FAILED_DAYS', () => {
  it('is 3, a persistently failing entity is retried for a few days then dropped', () => {
    // Bounded retry: without a cap the worker re-attempts and re-LOGS a broken
    // entity every day forever, growing adv_applied_rule_logs without limit.
    expect(GIVE_UP_AFTER_FAILED_DAYS).toBe(3);
  });

  it('is a positive integer, 0 would give up before the first retry', () => {
    expect(Number.isInteger(GIVE_UP_AFTER_FAILED_DAYS)).toBe(true);
    expect(GIVE_UP_AFTER_FAILED_DAYS).toBeGreaterThan(0);
  });
});

describe('isTargetingClause', () => {
  it('recognises auto-targeting expressions', () => {
    expect(isTargetingClause('TARGETING_EXPRESSION')).toBe(true);
    expect(isTargetingClause('TARGETING_EXPRESSION_PREDEFINED')).toBe(true);
  });

  it('is case-insensitive', () => {
    expect(isTargetingClause('targeting_expression')).toBe(true);
    expect(isTargetingClause('Targeting_Expression_Predefined')).toBe(true);
  });

  it('matches as a SUBSTRING, so a decorated value still routes correctly', () => {
    expect(isTargetingClause('SOMETHING_TARGETING_EXPRESSION_ELSE')).toBe(true);
  });

  it('treats real keyword match types as keywords, not targets', () => {
    // The routing decision: a keyword goes to the keyword applier (keywordId),
    // a target to the target applier (targetId). Getting it wrong sends the
    // wrong id field to Amazon and the whole batch is rejected.
    for (const matchType of ['EXACT', 'PHRASE', 'BROAD', 'NEGATIVE_EXACT', 'NEGATIVE_PHRASE']) {
      expect(isTargetingClause(matchType), matchType).toBe(false);
    }
  });

  it('treats absent and empty values as a keyword', () => {
    expect(isTargetingClause(null)).toBe(false);
    expect(isTargetingClause(undefined)).toBe(false);
    expect(isTargetingClause('')).toBe(false);
  });

  it('never throws for a non-string', () => {
    for (const v of [42, {}, [], true, Symbol.iterator]) {
      expect(() => isTargetingClause(v)).not.toThrow();
    }
  });
});

describe('buildResultMap', () => {
  it('marks a SUCCESS code as ok', () => {
    const m = buildResultMap([{ code: 'SUCCESS', keywordId: 'kw1' }]);
    expect(m.get('kw1')).toEqual({ ok: true });
  });

  it('is case-insensitive about the success code', () => {
    expect(buildResultMap([{ code: 'success', keywordId: 'kw1' }]).get('kw1')).toEqual({ ok: true });
  });

  it('marks anything else as failed, carrying `details` as the reason', () => {
    // `details` is the field AdApiUpdateResponse declares and the client emits.
    // This used to read `description`, which the declared type never had.
    const m = buildResultMap([
      { code: 'INVALID_ARGUMENT', keywordId: 'kw1', details: 'Bid below minimum' },
    ]);
    expect(m.get('kw1')).toEqual({ ok: false, reason: 'Bid below minimum' });
  });

  it('IGNORES a stray `description`, so a regression is visible rather than silent', () => {
    // If a writer ever reintroduces `description`, the reason falls back to the
    // code — which is exactly the bug this fix removed. Asserting the fallback
    // here means that regression shows up as a failing test.
    const m = buildResultMap([
      { code: 'INVALID_ARGUMENT', keywordId: 'kw1', description: 'Bid below minimum' } as never,
    ]);
    expect(m.get('kw1')).toEqual({ ok: false, reason: 'INVALID_ARGUMENT' });
  });

  it('falls back to the CODE when there are no details', () => {
    expect(buildResultMap([{ code: 'THROTTLED', keywordId: 'kw1' }]).get('kw1')).toEqual({
      ok: false,
      reason: 'THROTTLED',
    });
  });

  it('falls back to a generic reason when there is neither', () => {
    // The audit log always needs something to show the user; an empty reason
    // renders as a blank cell with no explanation.
    expect(buildResultMap([{ keywordId: 'kw1' }]).get('kw1')).toEqual({
      ok: false,
      reason: 'Amazon API error',
    });
  });

  it('prefers details over code for the reason', () => {
    const m = buildResultMap([{ code: 'ERR', keywordId: 'kw1', details: 'the real cause' }]);
    expect(m.get('kw1')?.reason).toBe('the real cause');
  });

  it('resolves the id in keywordId → targetId → campaignId order', () => {
    // The applier that ran determines which field Amazon echoes back; the
    // coalesce lets one map serve keyword, target and campaign responses.
    expect(buildResultMap([{ code: 'SUCCESS', keywordId: 'kw1' }]).has('kw1')).toBe(true);
    expect(buildResultMap([{ code: 'SUCCESS', targetId: 'tg1' }]).has('tg1')).toBe(true);
    expect(buildResultMap([{ code: 'SUCCESS', campaignId: 'cp1' }]).has('cp1')).toBe(true);
  });

  it('keywordId wins when several id fields are present', () => {
    const m = buildResultMap([{ code: 'SUCCESS', keywordId: 'kw1', targetId: 'tg1', campaignId: 'cp1' }]);
    expect(m.has('kw1')).toBe(true);
    expect(m.has('tg1')).toBe(false);
    expect(m.has('cp1')).toBe(false);
  });

  it('SKIPS a row with no usable id rather than keying on ""', () => {
    // An empty-string key would collide across every idless row and could be
    // read back as a result for the wrong entity.
    const m = buildResultMap([{ code: 'SUCCESS' }, { code: 'SUCCESS', keywordId: 'kw1' }]);
    expect(m.size).toBe(1);
    expect(m.has('')).toBe(false);
  });

  it('coerces a numeric id to a string, matching how the caller looks it up', () => {
    const m = buildResultMap([{ code: 'SUCCESS', keywordId: 12345 as never }]);
    expect(m.get('12345')).toEqual({ ok: true });
  });

  it('handles an empty response, and a null/undefined response, without throwing', () => {
    expect(buildResultMap([]).size).toBe(0);
    expect(buildResultMap(null as never).size).toBe(0);
    expect(buildResultMap(undefined as never).size).toBe(0);
  });

  it('tolerates null entries inside the array', () => {
    const m = buildResultMap([null as never, { code: 'SUCCESS', keywordId: 'kw1' }]);
    expect(m.size).toBe(1);
    expect(m.get('kw1')).toEqual({ ok: true });
  });

  it('LAST write wins for a duplicated id', () => {
    // A duplicate would be an Amazon-side anomaly. Pinned so the resolution is
    // at least deterministic rather than accidental.
    const m = buildResultMap([
      { code: 'SUCCESS', keywordId: 'kw1' },
      { code: 'ERROR', keywordId: 'kw1', details: 'later failure' },
    ]);
    expect(m.get('kw1')).toEqual({ ok: false, reason: 'later failure' });
  });

  it('maps a mixed batch, keeping every entity distinct', () => {
    // The realistic 100-item batch: some applied, some rejected.
    const m = buildResultMap([
      { code: 'SUCCESS', keywordId: 'kw1' },
      { code: 'INVALID_ARGUMENT', keywordId: 'kw2', details: 'Bid too low' },
      { code: 'SUCCESS', targetId: 'tg1' },
    ]);
    expect(m.size).toBe(3);
    expect(m.get('kw1')?.ok).toBe(true);
    expect(m.get('kw2')?.ok).toBe(false);
    expect(m.get('tg1')?.ok).toBe(true);
  });
});

describe('stateActionOf', () => {
  it('maps "paused" and "enabled" to a state change', () => {
    expect(stateActionOf({ bid_change_type: 'paused' })).toBe('PAUSED');
    expect(stateActionOf({ bid_change_type: 'enabled' })).toBe('ENABLED');
  });

  it('is case-insensitive', () => {
    expect(stateActionOf({ bid_change_type: 'PAUSED' })).toBe('PAUSED');
    expect(stateActionOf({ bid_change_type: 'Enabled' })).toBe('ENABLED');
  });

  it('returns null for every BID action, so a bid rule is not treated as a state change', () => {
    for (const action of ['INCREASE', 'DECREASE', 'SET_TO', 'increase_bids_percent', 'set_bids']) {
      expect(stateActionOf({ bid_change_type: action }), action).toBeNull();
    }
  });

  it('returns null for do_nothing and for an absent action', () => {
    expect(stateActionOf({ bid_change_type: 'do_nothing' })).toBeNull();
    expect(stateActionOf({})).toBeNull();
    expect(stateActionOf({ bid_change_type: null })).toBeNull();
    expect(stateActionOf({ bid_change_type: '' })).toBeNull();
  });

  it('does NOT accept the Amazon-style uppercase state names', () => {
    // The sub-rule column stores the FORM token ('paused'), not the Amazon
    // enum. Accepting both would be harmless, but pinning it records which
    // vocabulary this function speaks.
    expect(stateActionOf({ bid_change_type: 'ENABLED ' })).toBeNull();
    expect(stateActionOf({ bid_change_type: 'ARCHIVED' })).toBeNull();
  });

  it('returns only PAUSED, ENABLED or null, never another string', () => {
    const inputs = ['paused', 'enabled', 'INCREASE', '', null, undefined, 'archived', 42];
    for (const bid_change_type of inputs) {
      expect([null, 'PAUSED', 'ENABLED']).toContain(stateActionOf({ bid_change_type }));
    }
  });
});

describe('normalizeFormSubRule, criteria coercion', () => {
  it('coerces each threshold from string to number', () => {
    // The engine compares with `===`, so an un-coerced "40" never equals 40 and
    // the rule silently never fires.
    const out = normalizeFormSubRule({
      criteria: '[{"attribute":"acos","operator":">","value":"40"}]',
    });
    expect(out['criteria']).toEqual([{ attribute: 'acos', operator: '>', value: 40 }]);
  });

  it('coerces the "0" case, which is exactly what strict equality breaks on', () => {
    const out = normalizeFormSubRule({
      criteria: '[{"attribute":"unit_ordered","operator":"=","value":"0"}]',
    });
    expect((out['criteria'] as Array<{ value: unknown }>)[0]!.value).toBe(0);
  });

  it('the coerced criteria actually EVALUATE, where the raw ones would not', () => {
    // End-to-end proof of why the coercion exists, through the real evaluator.
    const raw = [{ attribute: 'unit_ordered', operator: '=', value: '0' }] as unknown as RuleCondition[];
    const coerced = normalizeFormSubRule({ criteria: JSON.stringify(raw) })['criteria'] as RuleCondition[];

    expect(evaluateAllConditions({ orders: 0 }, raw).passed).toBe(false);
    expect(evaluateAllConditions({ orders: 0 }, coerced).passed).toBe(true);
  });

  it('preserves every other field on each condition', () => {
    const out = normalizeFormSubRule({
      criteria: '[{"attribute":"acos","operator":">","value":"40","extra":"keep me"}]',
    });
    expect(out['criteria']).toEqual([
      { attribute: 'acos', operator: '>', value: 40, extra: 'keep me' },
    ]);
  });

  it('accepts an already-parsed criteria array', () => {
    const out = normalizeFormSubRule({ criteria: [{ attribute: 'acos', operator: '>', value: '40' }] });
    expect((out['criteria'] as Array<{ value: unknown }>)[0]!.value).toBe(40);
  });

  it('leaves an EMPTY criteria list untouched', () => {
    // No `criteria` key is written, so the engine reads the original — which
    // fails closed. Pinned so the empty case is known not to be rewritten.
    const out = normalizeFormSubRule({ criteria: '[]' });
    expect(out['criteria']).toBe('[]');
  });

  it('leaves malformed criteria untouched rather than replacing them', () => {
    const out = normalizeFormSubRule({ criteria: '{not json' });
    expect(out['criteria']).toBe('{not json');
  });

  it('an unparseable threshold becomes NaN, which fails every comparison', () => {
    // Fails CLOSED: `NaN > 40` is false, so a corrupt threshold makes the rule
    // not fire rather than fire wrongly. The right direction for live spend.
    const out = normalizeFormSubRule({
      criteria: '[{"attribute":"acos","operator":">","value":"abc"}]',
    });
    const value = (out['criteria'] as Array<{ value: number }>)[0]!.value;
    expect(Number.isNaN(value)).toBe(true);
    expect(evaluateAllConditions({ acos: 99 }, out['criteria'] as RuleCondition[]).passed).toBe(false);
  });

  it('tolerates a null condition inside the array', () => {
    const out = normalizeFormSubRule({ criteria: '[null]' });
    expect(out['criteria']).toEqual([{ value: Number.NaN }]);
  });

  it('does NOT mutate the input object', () => {
    const sub = { criteria: '[{"attribute":"acos","operator":">","value":"40"}]' };
    const snapshot = JSON.stringify(sub);
    normalizeFormSubRule(sub);
    expect(JSON.stringify(sub)).toBe(snapshot);
  });
});

describe('normalizeFormSubRule, bid action mapping', () => {
  it.each([
    ['decrease_bids_percent', 'DECREASE', 'PERCENTAGE'],
    ['decrease_bids_value', 'DECREASE', 'FIXED'],
    ['increase_bids_percent', 'INCREASE', 'PERCENTAGE'],
    ['increase_bids_value', 'INCREASE', 'FIXED'],
    ['set_bids', 'SET_TO', 'FIXED'],
  ])('%s → %s / %s', (token, type, valueType) => {
    const out = normalizeFormSubRule({ bid_change_type: token, bid_value: '15' });
    expect(out['bid_change_type']).toBe(type);
    expect(out['bid_value_type']).toBe(valueType);
    expect(out['bid_value']).toBe(15);
  });

  it('coerces bid_value to a number', () => {
    const out = normalizeFormSubRule({ bid_change_type: 'set_bids', bid_value: '1.25' });
    expect(out['bid_value']).toBe(1.25);
  });

  it('defaults bid_value to 0 when absent', () => {
    expect(normalizeFormSubRule({ bid_change_type: 'set_bids' })['bid_value']).toBe(0);
  });

  it('leaves CANONICAL tokens untouched, so an AI-strategy rule passes through', () => {
    // AI strategies already store INCREASE/DECREASE/SET_TO. Re-mapping them
    // would be a no-op at best and a corruption at worst.
    for (const token of ['INCREASE', 'DECREASE', 'SET_TO']) {
      const out = normalizeFormSubRule({ bid_change_type: token, bid_value: 10, bid_value_type: 'PERCENTAGE' });
      expect(out['bid_change_type'], token).toBe(token);
      expect(out['bid_value_type'], token).toBe('PERCENTAGE');
      expect(out['bid_value']).toBe(10);
    }
  });

  it('leaves state and do_nothing actions untouched', () => {
    for (const token of ['paused', 'enabled', 'do_nothing']) {
      expect(normalizeFormSubRule({ bid_change_type: token })['bid_change_type'], token).toBe(token);
    }
  });

  describe('the single limit box', () => {
    it('a DECREASE reads the limit as a FLOOR (min_bid) and clears max_bid', () => {
      // The form shows one field. For a decrease it can only sensibly mean
      // "don't go below this"; feeding it to max_bid would cap the bid at the
      // floor and turn every decrease into a jump to that value.
      const out = normalizeFormSubRule({
        bid_change_type: 'decrease_bids_percent',
        bid_value: '10',
        max_bid: '0.50',
      });
      expect(out['min_bid']).toBe(0.5);
      expect(out['max_bid']).toBeUndefined();
    });

    it('an INCREASE reads the limit as a CEILING (max_bid)', () => {
      const out = normalizeFormSubRule({
        bid_change_type: 'increase_bids_percent',
        bid_value: '10',
        max_bid: '2.50',
      });
      expect(out['max_bid']).toBe(2.5);
      expect(out['min_bid']).toBeUndefined();
    });

    it('SET_TO reads the limit as a ceiling', () => {
      const out = normalizeFormSubRule({
        bid_change_type: 'set_bids',
        bid_value: '1.00',
        max_bid: '2.50',
      });
      expect(out['max_bid']).toBe(2.5);
    });

    it('an EMPTY limit becomes undefined, not 0', () => {
      // `Number('')` is 0, which as a max_bid would clamp every bid to zero.
      // The `!== ''` guard is what prevents that.
      for (const raw of ['', null, undefined]) {
        const out = normalizeFormSubRule({
          bid_change_type: 'increase_bids_percent',
          bid_value: '10',
          max_bid: raw,
        });
        expect(out['max_bid'], String(raw)).toBeUndefined();
      }
    });

    it('an UNPARSEABLE limit becomes undefined rather than NaN', () => {
      // A NaN max_bid would make `newBid > max_bid` false and silently disable
      // the ceiling — worse than having no ceiling configured, because the user
      // thinks they set one. The Number.isNaN guard turns it into "unset".
      const out = normalizeFormSubRule({
        bid_change_type: 'increase_bids_percent',
        bid_value: '10',
        max_bid: 'abc',
      });
      expect(out['max_bid']).toBeUndefined();
    });

    it('a limit of "0" IS honoured for a decrease floor', () => {
      // `!== ''` not truthiness, so an explicit zero floor survives.
      const out = normalizeFormSubRule({
        bid_change_type: 'decrease_bids_percent',
        bid_value: '10',
        max_bid: '0',
      });
      expect(out['min_bid']).toBe(0);
    });
  });
});

describe('normalizeFormSubRule, portfolio budget-cap actions', () => {
  it.each([
    ['decrease_budget_caps_percent', 'DECREASE', 'PERCENTAGE'],
    ['decrease_budget_caps_value', 'DECREASE', 'FIXED'],
    ['increase_budget_caps_percent', 'INCREASE', 'PERCENTAGE'],
    ['increase_budget_caps_value', 'INCREASE', 'FIXED'],
    ['set_budget_caps', 'SET_TO', 'FIXED'],
  ])('%s → %s / %s', (token, type, valueType) => {
    const out = normalizeFormSubRule({ bid_change_type: token, bid_value: '25' });
    expect(out['bid_change_type']).toBe(type);
    expect(out['bid_value_type']).toBe(valueType);
    expect(out['bid_value']).toBe(25);
  });

  it('does NOT set min_bid or max_bid, a portfolio cap has no bid limit box', () => {
    const out = normalizeFormSubRule({
      bid_change_type: 'decrease_budget_caps_percent',
      bid_value: '25',
      max_bid: '0.50',
    });
    expect(out['min_bid']).toBeUndefined();
    // max_bid is carried through from the spread, untouched by the portfolio path.
    expect(out['max_bid']).toBe('0.50');
  });

  it('the bid and portfolio token sets do not overlap', () => {
    // Both maps are consulted on the same field, so an overlapping token would
    // be mapped twice and the second would win silently.
    const bidTokens = ['decrease_bids_percent', 'decrease_bids_value', 'increase_bids_percent', 'increase_bids_value', 'set_bids'];
    const portfolioTokens = ['decrease_budget_caps_percent', 'decrease_budget_caps_value', 'increase_budget_caps_percent', 'increase_budget_caps_value', 'set_budget_caps'];
    expect(bidTokens.filter((t) => portfolioTokens.includes(t))).toEqual([]);
  });
});

describe('normalizeFormSubRule, filtered_by reshaping', () => {
  it('lifts nested campaigns into a campaign_list map', () => {
    const out = normalizeFormSubRule({
      filtered_by: JSON.stringify({
        campaign_list: [
          { campaign_id: '111', campaign_name: 'Alpha' },
          { campaign_id: '222', campaign_name: 'Beta' },
        ],
      }),
    });
    expect(out['campaign_list']).toEqual({ '111': 'Alpha', '222': 'Beta' });
  });

  it('reshapes filtered_by into the canonical {field,value} array', () => {
    const out = normalizeFormSubRule({
      filtered_by: JSON.stringify({ keyword_match_type: 'EXACT', campaign_list: [] }),
    });
    expect(out['filtered_by']).toEqual([{ field: 'match_type', value: 'EXACT' }]);
  });

  it('produces an EMPTY filters array when there is no match type', () => {
    const out = normalizeFormSubRule({
      filtered_by: JSON.stringify({ campaign_list: [{ campaign_id: '1', campaign_name: 'A' }] }),
    });
    expect(out['filtered_by']).toEqual([]);
  });

  it('coerces numeric campaign ids to string keys', () => {
    const out = normalizeFormSubRule({
      filtered_by: JSON.stringify({ campaign_list: [{ campaign_id: 111, campaign_name: 'Alpha' }] }),
    });
    expect(out['campaign_list']).toEqual({ '111': 'Alpha' });
  });

  it('defaults a missing campaign_name to an empty string, keeping the id', () => {
    // The id is what scopes the rule; the name is only for the audit log. A
    // nameless campaign must still be included.
    const out = normalizeFormSubRule({
      filtered_by: JSON.stringify({ campaign_list: [{ campaign_id: '111' }] }),
    });
    expect(out['campaign_list']).toEqual({ '111': '' });
  });

  it('SKIPS an entry with no campaign_id', () => {
    // An idless entry would key on "" and, worse, could make an unscoped rule
    // look scoped — the exact situation shouldSkipUnscoped guards against.
    const out = normalizeFormSubRule({
      filtered_by: JSON.stringify({
        campaign_list: [{ campaign_name: 'no id' }, { campaign_id: '', campaign_name: 'blank' }, { campaign_id: '1', campaign_name: 'ok' }],
      }),
    });
    expect(out['campaign_list']).toEqual({ '1': 'ok' });
  });

  it('does NOT overwrite campaign_list when the nested list is EMPTY', () => {
    // `if (campaigns.length)`. An empty nested list leaves any existing
    // campaign_list intact rather than blanking a scoped rule.
    const out = normalizeFormSubRule({
      campaign_list: '{"999":"Existing"}',
      filtered_by: JSON.stringify({ campaign_list: [], keyword_match_type: 'EXACT' }),
    });
    expect(out['campaign_list']).toBe('{"999":"Existing"}');
  });

  it('lifts a portfolio_list ARRAY to a flat portfolio_ids array', () => {
    const out = normalizeFormSubRule({
      filtered_by: JSON.stringify({ portfolio_list: ['p1', 'p2'] }),
    });
    expect(out['portfolio_ids']).toEqual(['p1', 'p2']);
  });

  it('wraps a SINGLE portfolio id into an array', () => {
    // The form sends either shape depending on the select mode; the engine
    // always wants an array.
    const out = normalizeFormSubRule({ filtered_by: JSON.stringify({ portfolio_list: 'p1' }) });
    expect(out['portfolio_ids']).toEqual(['p1']);
  });

  it('coerces numeric portfolio ids to strings and drops empty ones', () => {
    const out = normalizeFormSubRule({
      filtered_by: JSON.stringify({ portfolio_list: [111, '', '222'] }),
    });
    expect(out['portfolio_ids']).toEqual(['111', '222']);
  });

  it('DROPS a null in portfolio_list instead of stringifying it to "null"', () => {
    // REGRESSION GUARD. `.map(String)` turned null into the four-character
    // string 'null', which is TRUTHY and so survived `.filter(Boolean)`. The
    // bogus id then reached the portfolio query and matched nothing.
    //
    // Outcome is unchanged either way — no portfolio is named 'null', so no bid
    // moved — but the id list is now honest, and a rule left with NO valid
    // portfolios hits executePortfolioBudgetRule's empty-list guard and skips
    // with a log rather than silently querying nothing.
    const out = normalizeFormSubRule({
      filtered_by: JSON.stringify({ portfolio_list: [111, null, '222'] }),
    });
    expect(out['portfolio_ids']).toEqual(['111', '222']);
  });

  it('drops a nested undefined too, however it arrives', () => {
    // JSON.stringify turns an undefined array element into null, so a form field
    // left blank reaches here as null and takes the same path.
    expect(
      normalizeFormSubRule({ filtered_by: { portfolio_list: [undefined, 'p2'] } })['portfolio_ids'],
    ).toEqual(['p2']);
    expect(
      normalizeFormSubRule({ filtered_by: JSON.stringify({ portfolio_list: [null, 'p2'] }) })['portfolio_ids'],
    ).toEqual(['p2']);
  });

  it('trims whitespace and drops blank portfolio ids', () => {
    expect(
      normalizeFormSubRule({ filtered_by: { portfolio_list: [' p1 ', '', '   ', 'p2'] } })['portfolio_ids'],
    ).toEqual(['p1', 'p2']);
  });

  it('a portfolio_list of only nullish entries yields an EMPTY list, not ["null"]', () => {
    // The case the empty-list guard downstream depends on.
    expect(
      normalizeFormSubRule({ filtered_by: { portfolio_list: [null, undefined] } })['portfolio_ids'],
    ).toEqual([]);
  });

  it('now agrees with normalizeCampaignIds on the same input class', () => {
    // The two normalisers used to disagree: harvesting's handled nullish
    // elements, this one did not. They match now.
    const ids = normalizeFormSubRule({ filtered_by: { portfolio_list: [null, '111', ' 222 '] } })[
      'portfolio_ids'
    ];
    expect(ids).toEqual(['111', '222']);
  });

  it('does not set portfolio_ids when portfolio_list is absent or empty', () => {
    for (const portfolio_list of [undefined, '']) {
      const out = normalizeFormSubRule({ filtered_by: JSON.stringify({ portfolio_list }) });
      expect(out['portfolio_ids'], String(portfolio_list)).toBeUndefined();
    }
  });

  it('the portfolio ids SURVIVE the filtered_by reshape that drops them', () => {
    // filtered_by is rewritten to a {field,value} array which has no place for
    // portfolios, so lifting them to portfolio_ids first is what keeps a
    // portfolio-scoped rule scoped.
    const out = normalizeFormSubRule({
      filtered_by: JSON.stringify({ portfolio_list: ['p1'], keyword_match_type: 'EXACT' }),
    });
    expect(out['portfolio_ids']).toEqual(['p1']);
    expect(out['filtered_by']).toEqual([{ field: 'match_type', value: 'EXACT' }]);
    expect(JSON.stringify(out['filtered_by'])).not.toContain('p1');
  });

  it('leaves a CANONICAL filtered_by array untouched', () => {
    // An AI-strategy or already-normalised rule must pass through unchanged.
    const canonical = [{ field: 'match_type', value: 'BROAD' }];
    const out = normalizeFormSubRule({ filtered_by: canonical });
    expect(out['filtered_by']).toBe(canonical);
    expect(out['campaign_list']).toBeUndefined();
  });

  it('leaves filtered_by untouched when it is absent or malformed', () => {
    expect(normalizeFormSubRule({})['filtered_by']).toBeUndefined();
    expect(normalizeFormSubRule({ filtered_by: '{bad' })['filtered_by']).toBe('{bad');
    expect(normalizeFormSubRule({ filtered_by: 'null' })['filtered_by']).toBe('null');
  });

  it('accepts an already-parsed filtered_by OBJECT', () => {
    const out = normalizeFormSubRule({
      filtered_by: { campaign_list: [{ campaign_id: '1', campaign_name: 'A' }], keyword_match_type: 'EXACT' },
    });
    expect(out['campaign_list']).toEqual({ '1': 'A' });
    expect(out['filtered_by']).toEqual([{ field: 'match_type', value: 'EXACT' }]);
  });
});

describe('normalizeFormSubRule, end to end', () => {
  it('turns a complete form payload into an engine-ready sub-rule', () => {
    const formSubRule = {
      id: 42,
      bid_change_type: 'decrease_bids_percent',
      bid_value: '15',
      max_bid: '0.30',
      criteria: '[{"attribute":"acos","operator":">","value":"45"},{"attribute":"clicks","operator":">=","value":"20"}]',
      filtered_by: JSON.stringify({
        campaign_list: [{ campaign_id: '111', campaign_name: 'Alpha' }],
        keyword_match_type: 'EXACT',
      }),
    };

    expect(normalizeFormSubRule(formSubRule)).toEqual({
      id: 42,
      bid_change_type: 'DECREASE',
      bid_value_type: 'PERCENTAGE',
      bid_value: 15,
      min_bid: 0.3,
      max_bid: undefined,
      criteria: [
        { attribute: 'acos', operator: '>', value: 45 },
        { attribute: 'clicks', operator: '>=', value: 20 },
      ],
      campaign_list: { '111': 'Alpha' },
      filtered_by: [{ field: 'match_type', value: 'EXACT' }],
    });
  });

  it('the normalised output produces campaign ids that pass shouldSkipUnscoped', () => {
    // Ties the two functions together: a properly-scoped form rule must not be
    // skipped as unscoped.
    const out = normalizeFormSubRule({
      filtered_by: JSON.stringify({ campaign_list: [{ campaign_id: '111', campaign_name: 'Alpha' }] }),
    });
    const ids = Object.keys(out['campaign_list'] as Record<string, string>).filter(Boolean);

    expect(ids).toEqual(['111']);
    expect(shouldSkipUnscoped(out, ids, 42)).toBe(false);
  });

  it('a form rule whose campaigns all lack ids IS caught as unscoped', () => {
    const out = normalizeFormSubRule({
      campaign_list: '{}',
      filtered_by: JSON.stringify({ campaign_list: [{ campaign_name: 'no id' }] }),
    });
    const ids = Object.keys(out['campaign_list'] as Record<string, string> | string).filter(Boolean);
    expect(shouldSkipUnscoped(out, ids as string[], 42)).toBe(true);
  });

  it('is idempotent, normalising twice changes nothing further', () => {
    // The worker may normalise a rule that was already normalised upstream; a
    // second pass must not re-map canonical tokens into something else.
    const formSubRule = {
      bid_change_type: 'increase_bids_value',
      bid_value: '0.10',
      max_bid: '2.00',
      criteria: '[{"attribute":"acos","operator":"<","value":"20"}]',
      filtered_by: JSON.stringify({ campaign_list: [{ campaign_id: '1', campaign_name: 'A' }] }),
    };

    const once = normalizeFormSubRule(formSubRule);
    expect(normalizeFormSubRule(once)).toEqual(once);
  });

  it('passes an AI-strategy sub-rule through untouched', () => {
    // AI strategies store canonical tokens, [] for time_periods and a real
    // campaign_list. None of the form paths should engage.
    const aiSubRule = {
      id: 7,
      bid_change_type: 'INCREASE',
      bid_value_type: 'PERCENTAGE',
      bid_value: 15,
      max_bid: 2.5,
      min_bid: 0.2,
      criteria: [{ attribute: 'acos', operator: '<=', value: 50 }],
      campaign_list: { '111': 'Alpha' },
      filtered_by: [],
      time_periods: [],
    };

    expect(normalizeFormSubRule(aiSubRule)).toEqual(aiSubRule);
  });
});

/**
 * `normalizeAsinList` is the inventory guard's scope filter. If it returns an
 * empty list for a rule the seller DID scope by ASIN, the guard falls back to
 * "every advertised product in the selected campaigns" — a much wider blast
 * radius than the rule asked for. So every shape the field has ever been stored
 * in has to survive it.
 *
 * Upper-casing matters because the values are compared against report columns
 * that hold whatever Amazon sent.
 */
describe('normalizeAsinList, the inventory guard scope filter', () => {
  it('reads a JSON array of ASINs', () => {
    expect(normalizeAsinList('["B01ABCDEFG","B02ABCDEFG"]')).toEqual(['B01ABCDEFG', 'B02ABCDEFG']);
  });

  it('reads an already-parsed array', () => {
    expect(normalizeAsinList(['B01ABCDEFG'])).toEqual(['B01ABCDEFG']);
  });

  it('upper-cases and trims', () => {
    expect(normalizeAsinList('[" b01abcdefg "]')).toEqual(['B01ABCDEFG']);
  });

  it('de-duplicates, including across differing case', () => {
    expect(normalizeAsinList('["B01ABCDEFG","b01abcdefg"]')).toEqual(['B01ABCDEFG']);
  });

  it('reads objects, under any of the ASIN column names in use', () => {
    expect(normalizeAsinList([
      { asin: 'B01ABCDEFG' },
      { asin1: 'B02ABCDEFG' },
      { advertised_asin: 'B03ABCDEFG' },
      { child_asin: 'B04ABCDEFG' },
    ])).toEqual(['B01ABCDEFG', 'B02ABCDEFG', 'B03ABCDEFG', 'B04ABCDEFG']);
  });

  it('reads a map keyed by ASIN', () => {
    expect(normalizeAsinList('{"B01ABCDEFG":"Widget","B02ABCDEFG":"Gadget"}'))
      .toEqual(['B01ABCDEFG', 'B02ABCDEFG']);
  });

  it('returns empty for every "no selection" shape rather than throwing', () => {
    for (const empty of [null, undefined, '', '[]', '{}', 'not json', 0, false]) {
      expect(normalizeAsinList(empty)).toEqual([]);
    }
  });

  it('drops blank and unusable entries instead of passing them to the query', () => {
    expect(normalizeAsinList(['B01ABCDEFG', '', '   ', null, undefined, {}]))
      .toEqual(['B01ABCDEFG']);
  });

  it('never turns a null into the string "null", that would filter to nothing', () => {
    // JSON.stringify writes an undefined array element as null, so a blank form
    // field really does arrive this way. String(null) is 'null', which is truthy.
    expect(normalizeAsinList('[null, "B01ABCDEFG"]')).toEqual(['B01ABCDEFG']);
  });
});

describe('normalizeFormSubRule, negative_criteria thresholds', () => {
  /**
   * negative_criteria carries the inventory guard's RESUME level, and the form
   * stores every threshold as a string. The comparator uses strict equality for
   * '=', so an un-coerced "21" never matches 21 and the rule silently never
   * resumes — the same trap the pause criteria were already coerced for.
   */
  it('coerces the resume threshold to a number', () => {
    const out = normalizeFormSubRule({
      negative_criteria: '[{"attribute":"days_of_stock","operator":">=","value":"21"}]',
    });

    expect(out['negative_criteria']).toEqual([
      { attribute: 'days_of_stock', operator: '>=', value: 21 },
    ]);
  });

  it('coerces the wasteful-term thresholds of a search-term rule the same way', () => {
    const out = normalizeFormSubRule({
      negative_criteria: '[{"attribute":"clicks","operator":">","value":"10"},{"attribute":"acos","operator":">=","value":"0"}]',
    });

    expect(out['negative_criteria']).toEqual([
      { attribute: 'clicks', operator: '>', value: 10 },
      { attribute: 'acos', operator: '>=', value: 0 },
    ]);
  });

  it('leaves the key untouched when there is no resume condition', () => {
    for (const empty of ['[]', '', null, undefined]) {
      const out = normalizeFormSubRule({ negative_criteria: empty });
      expect(out['negative_criteria']).toBe(empty);
    }
  });

  it('does not invent the key on a rule that never had one', () => {
    expect('negative_criteria' in normalizeFormSubRule({ criteria: '[]' })).toBe(false);
  });
});

describe('a bid rule made by B Mate reads like one the Rule Book form made', () => {
  it('normalizes to the engine shape: decrease %, floor, campaigns, criteria', async () => {
    const { bidRuleForm } = await import('../../services/bmate-tools.service.js');
    const { body } = bidRuleForm(
      { conditions: [{ metric: 'acos', operator: '>', value: 40 }, { metric: 'clicks', operator: '>=', value: 10 }], action: 'lower_percent', amount: 20, limit: 0.3, lookback_days: 14 },
      { minBid: 0.02, name: 'Cut high ACoS', campaigns: [{ campaign_id: '111', campaign_name: 'Shoes', campaign_type: 'SPONSORED_PRODUCTS' }], marketplaceId: 'ATVPDKIKX0DER' },
    );
    expect(body).toMatchObject({ rule_type: 'bid', rule_mode: 'auto-run', rule_status: 'INACTIVE', advertising_type: 'SPONSORED_PRODUCTS' });
    const sub = (body['sub_rules'] as Array<Record<string, unknown>>)[0]!;
    const n = normalizeFormSubRule(JSON.parse(JSON.stringify(sub)));
    expect(n['bid_change_type']).toBe('DECREASE');
    expect(n['bid_value_type']).toBe('PERCENTAGE');
    expect(n['bid_value']).toBe(20);
    expect(n['min_bid']).toBe(0.3);
    expect(n['campaign_list']).toEqual({ '111': 'Shoes' });
    expect((n['criteria'] as Array<{ attribute: string; value: unknown }>).map((c) => [c.attribute, Number(c.value)])).toEqual([['acos', 40], ['clicks', 10]]);
  }, 30_000); // importing bmate-tools.service is slow under a full parallel run
});
