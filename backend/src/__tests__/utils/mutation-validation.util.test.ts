/**
 * Tests for mutation-validation.util — the last check before a payload is sent
 * to the Amazon Advertising API.
 *
 * WHY THE BOUNDARIES ARE PINNED INCLUSIVELY
 * Amazon rejects an out-of-range bid or budget with a 400 INVALID_ARGUMENT for
 * the WHOLE batch, so one bad item in a bulk update loses the other 99. These
 * checks exist to catch that locally. An off-by-one at a boundary either lets a
 * rejected value through (batch lost) or blocks a legal one (silent no-op), so
 * both sides of each limit are asserted.
 *
 * A THIRD COPY OF THE BID BOUNDS LIVES HERE
 * MIN_BID/MAX_BID are declared in this module, again in bid-adjustment.util as
 * GLOBAL_MIN_BID/GLOBAL_MAX_BID, and implicitly in rule-engine.util (which has
 * none). The drift test at the bottom pins that this module's
 * `enforceBidBoundaries` and bid-adjustment's `enforceBidCap` agree exactly, so
 * a change to one is caught rather than producing two different "valid" ranges.
 */

import { describe, expect, it } from 'vitest';
import {
  enforceBidBoundaries,
  validateBidUpdate,
  validateBulkCampaignMutation,
  validateCampaignMutation,
  validateCreateCampaign,
  validateKeywordMutation,
  validateNegativeKeywordMutation,
  validateProductTargeting,
} from '../../utils/mutation-validation.util.js';
import { enforceBidCap } from '../../utils/bid-adjustment.util.js';

const MIN_BID = 0.02;
const MAX_BID = 1000;
const MIN_BUDGET = 1;
const MAX_BUDGET = 100_000;

describe('validateCampaignMutation', () => {
  it('accepts a minimal valid payload', () => {
    expect(validateCampaignMutation({ campaign_id: '123' })).toEqual({ valid: true, errors: [] });
  });

  it('requires campaign_id', () => {
    const r = validateCampaignMutation({});
    expect(r.valid).toBe(false);
    expect(r.errors).toContain('campaign_id is required');
  });

  it('treats an empty-string and a 0 campaign_id as missing', () => {
    // The check is `!payload['campaign_id']`, so any falsy id fails. Amazon ids
    // are non-zero numeric strings, so this is safe — but it means a genuine
    // id of 0 could never be updated.
    expect(validateCampaignMutation({ campaign_id: '' }).valid).toBe(false);
    expect(validateCampaignMutation({ campaign_id: 0 }).valid).toBe(false);
  });

  it('accepts a numeric campaign_id as well as a string', () => {
    expect(validateCampaignMutation({ campaign_id: 123 }).valid).toBe(true);
  });

  describe('bid bounds', () => {
    it('accepts both inclusive boundaries', () => {
      expect(validateCampaignMutation({ campaign_id: '1', bid: MIN_BID }).valid).toBe(true);
      expect(validateCampaignMutation({ campaign_id: '1', bid: MAX_BID }).valid).toBe(true);
    });

    it('rejects just outside either boundary', () => {
      expect(validateCampaignMutation({ campaign_id: '1', bid: 0.019 }).valid).toBe(false);
      expect(validateCampaignMutation({ campaign_id: '1', bid: 1000.01 }).valid).toBe(false);
    });

    it('rejects a negative bid and NaN', () => {
      expect(validateCampaignMutation({ campaign_id: '1', bid: -1 }).valid).toBe(false);
      expect(validateCampaignMutation({ campaign_id: '1', bid: 'abc' }).valid).toBe(false);
    });

    it('names the range in the error so the log explains the rejection', () => {
      const r = validateCampaignMutation({ campaign_id: '1', bid: 0 });
      expect(r.errors).toContain(`bid must be between ${MIN_BID} and ${MAX_BID}`);
    });

    it('skips the bid check entirely when bid is absent', () => {
      // `!== undefined`, so a state-only update is not forced to carry a bid.
      expect(validateCampaignMutation({ campaign_id: '1', state: 'PAUSED' }).valid).toBe(true);
    });

    it('a bid of null is CHECKED, not skipped, and fails', () => {
      // `null !== undefined` is true, so null enters the check: Number(null) is
      // 0, which is below MIN_BID. A caller meaning "leave the bid alone" must
      // omit the key, not send null.
      expect(validateCampaignMutation({ campaign_id: '1', bid: null }).valid).toBe(false);
    });

    it('accepts a numeric string bid', () => {
      expect(validateCampaignMutation({ campaign_id: '1', bid: '1.50' }).valid).toBe(true);
    });
  });

  describe('budget bounds', () => {
    it('accepts both inclusive boundaries', () => {
      expect(validateCampaignMutation({ campaign_id: '1', budget: MIN_BUDGET }).valid).toBe(true);
      expect(validateCampaignMutation({ campaign_id: '1', budget: MAX_BUDGET }).valid).toBe(true);
    });

    it('rejects just outside either boundary', () => {
      expect(validateCampaignMutation({ campaign_id: '1', budget: 0.99 }).valid).toBe(false);
      expect(validateCampaignMutation({ campaign_id: '1', budget: 100_001 }).valid).toBe(false);
    });

    it('rejects 0 — Amazon has no zero-budget campaign', () => {
      expect(validateCampaignMutation({ campaign_id: '1', budget: 0 }).valid).toBe(false);
    });
  });

  describe('state', () => {
    it.each(['ENABLED', 'PAUSED', 'ARCHIVED'])('accepts %s', (state) => {
      expect(validateCampaignMutation({ campaign_id: '1', state }).valid).toBe(true);
    });

    it('is case-sensitive — lowercase is rejected', () => {
      expect(validateCampaignMutation({ campaign_id: '1', state: 'enabled' }).valid).toBe(false);
    });

    it('rejects an unknown state and lists the legal values', () => {
      const r = validateCampaignMutation({ campaign_id: '1', state: 'DELETED' });
      expect(r.valid).toBe(false);
      expect(r.errors[0]).toContain('ENABLED, PAUSED, ARCHIVED');
    });
  });

  it('accumulates every error rather than stopping at the first', () => {
    const r = validateCampaignMutation({ bid: -1, budget: 0, state: 'NOPE' });
    expect(r.valid).toBe(false);
    expect(r.errors).toHaveLength(4);
  });
});

describe('validateBulkCampaignMutation', () => {
  const ok = (id: string) => ({ campaign_id: id, bid: 1 });

  it('accepts a valid batch', () => {
    expect(validateBulkCampaignMutation([ok('1'), ok('2')])).toEqual({ valid: true, errors: [] });
  });

  it('rejects an empty array with a single explanatory error', () => {
    expect(validateBulkCampaignMutation([])).toEqual({
      valid: false,
      errors: ['At least one campaign item is required'],
    });
  });

  it('rejects a non-array without throwing', () => {
    expect(validateBulkCampaignMutation(null as never).valid).toBe(false);
    expect(validateBulkCampaignMutation(undefined as never).valid).toBe(false);
    expect(validateBulkCampaignMutation('nope' as never).valid).toBe(false);
  });

  it('accepts exactly 100 items — the boundary is inclusive', () => {
    const batch = Array.from({ length: 100 }, (_, i) => ok(String(i)));
    expect(validateBulkCampaignMutation(batch).valid).toBe(true);
  });

  it('rejects 101 items, matching the chunk size the Amazon client uses', () => {
    const batch = Array.from({ length: 101 }, (_, i) => ok(String(i)));
    const r = validateBulkCampaignMutation(batch);
    expect(r.valid).toBe(false);
    expect(r.errors).toContain('Bulk update limit is 100 campaigns per request');
  });

  it('prefixes each item error with its index, so the caller can locate the bad row', () => {
    const r = validateBulkCampaignMutation([ok('1'), { campaign_id: '2', bid: -5 }]);
    expect(r.valid).toBe(false);
    expect(r.errors).toContain(`Item 1: bid must be between ${MIN_BID} and ${MAX_BID}`);
  });

  it('reports every bad item, not just the first', () => {
    const r = validateBulkCampaignMutation([{ bid: -1 }, { bid: -1 }, { bid: -1 }]);
    expect(r.errors.filter((e) => e.includes('campaign_id is required'))).toHaveLength(3);
  });

  it('an oversized batch STILL validates each item, so both problems surface together', () => {
    const batch = Array.from({ length: 101 }, () => ({ bid: -1 }));
    const r = validateBulkCampaignMutation(batch);
    expect(r.errors[0]).toBe('Bulk update limit is 100 campaigns per request');
    expect(r.errors.length).toBeGreaterThan(101);
  });
});

describe('validateCreateCampaign', () => {
  const valid = { campaign_name: 'Alpha', marketplace_id: 'ATVPDKIKX0DER', budget: 10 };

  it('accepts a valid payload', () => {
    expect(validateCreateCampaign(valid)).toEqual({ valid: true, errors: [] });
  });

  it('requires campaign_name and marketplace_id', () => {
    const r = validateCreateCampaign({ budget: 10 });
    expect(r.errors).toContain('campaign_name is required');
    expect(r.errors).toContain('marketplace_id is required');
  });

  it('accepts daily_budget as an alias for budget', () => {
    expect(validateCreateCampaign({ ...valid, budget: undefined, daily_budget: 10 }).valid).toBe(true);
  });

  it('a budget of 0 is NOT replaced by daily_budget — `??` keeps the 0 and it fails', () => {
    // `payload['budget'] ?? payload['daily_budget']` only falls through on
    // null/undefined, so an explicit 0 wins over a valid daily_budget and the
    // request is rejected. Correct, and worth pinning: `||` here would have
    // silently used the alias instead.
    const r = validateCreateCampaign({ ...valid, budget: 0, daily_budget: 50 });
    expect(r.valid).toBe(false);
    expect(r.errors).toContain(`budget must be at least ${MIN_BUDGET}`);
  });

  it('requires a budget at or above the minimum, with no upper bound on create', () => {
    expect(validateCreateCampaign({ ...valid, budget: MIN_BUDGET }).valid).toBe(true);
    expect(validateCreateCampaign({ ...valid, budget: 0.99 }).valid).toBe(false);
    // Deliberate asymmetry with validateCampaignMutation, which caps at 100k.
    expect(validateCreateCampaign({ ...valid, budget: 999_999 }).valid).toBe(true);
  });

  it('rejects a missing or unparseable budget', () => {
    expect(validateCreateCampaign({ campaign_name: 'A', marketplace_id: 'M' }).valid).toBe(false);
    expect(validateCreateCampaign({ ...valid, budget: 'abc' }).valid).toBe(false);
  });

  it.each(['MANUAL', 'AUTO'])('accepts targeting_type %s', (targeting_type) => {
    expect(validateCreateCampaign({ ...valid, targeting_type }).valid).toBe(true);
  });

  it('rejects an unknown targeting_type', () => {
    const r = validateCreateCampaign({ ...valid, targeting_type: 'SEMI' });
    expect(r.errors).toContain('targeting_type must be MANUAL or AUTO');
  });

  it('skips the targeting_type check when it is absent or falsy', () => {
    expect(validateCreateCampaign({ ...valid, targeting_type: '' }).valid).toBe(true);
  });
});

describe('validateKeywordMutation', () => {
  const valid = { ad_group_id: 'ag1', campaign_id: 'c1', keyword_text: 'running shoes' };

  it('accepts a valid payload', () => {
    expect(validateKeywordMutation(valid)).toEqual({ valid: true, errors: [] });
  });

  it('requires all three identifiers', () => {
    const r = validateKeywordMutation({});
    expect(r.errors).toEqual([
      'ad_group_id is required',
      'campaign_id is required',
      'keyword_text is required',
    ]);
  });

  it.each(['EXACT', 'PHRASE', 'BROAD'])('accepts match_type %s', (match_type) => {
    expect(validateKeywordMutation({ ...valid, match_type }).valid).toBe(true);
  });

  it('rejects a NEGATIVE match type here — negatives have their own validator', () => {
    expect(validateKeywordMutation({ ...valid, match_type: 'NEGATIVE_EXACT' }).valid).toBe(false);
  });

  it('applies the same bid bounds as a campaign mutation', () => {
    expect(validateKeywordMutation({ ...valid, bid: MIN_BID }).valid).toBe(true);
    expect(validateKeywordMutation({ ...valid, bid: 0.019 }).valid).toBe(false);
    expect(validateKeywordMutation({ ...valid, bid: MAX_BID + 1 }).valid).toBe(false);
  });
});

describe('validateNegativeKeywordMutation', () => {
  const valid = { campaign_id: 'c1', keyword_text: 'cheap' };

  it('accepts a valid payload — ad_group_id is NOT required for a campaign negative', () => {
    expect(validateNegativeKeywordMutation(valid)).toEqual({ valid: true, errors: [] });
  });

  it('requires campaign_id and keyword_text', () => {
    const r = validateNegativeKeywordMutation({});
    expect(r.errors).toEqual(['campaign_id is required', 'keyword_text is required']);
  });

  it.each(['NEGATIVE_EXACT', 'NEGATIVE_PHRASE'])('accepts %s', (match_type) => {
    expect(validateNegativeKeywordMutation({ ...valid, match_type }).valid).toBe(true);
  });

  it('rejects a POSITIVE match type — the two validators do not overlap', () => {
    expect(validateNegativeKeywordMutation({ ...valid, match_type: 'EXACT' }).valid).toBe(false);
    expect(validateNegativeKeywordMutation({ ...valid, match_type: 'BROAD' }).valid).toBe(false);
  });

  it('has no NEGATIVE_BROAD — Amazon does not support it for campaign negatives', () => {
    expect(validateNegativeKeywordMutation({ ...valid, match_type: 'NEGATIVE_BROAD' }).valid).toBe(false);
  });
});

describe('validateBidUpdate', () => {
  it('accepts a valid pair', () => {
    expect(validateBidUpdate('kw1', 1.5)).toEqual({ valid: true, errors: [] });
  });

  it('requires a keywordId', () => {
    expect(validateBidUpdate('', 1.5).errors).toContain('keywordId is required');
  });

  it('applies the inclusive bid bounds', () => {
    expect(validateBidUpdate('kw1', MIN_BID).valid).toBe(true);
    expect(validateBidUpdate('kw1', MAX_BID).valid).toBe(true);
    expect(validateBidUpdate('kw1', 0.019).valid).toBe(false);
    expect(validateBidUpdate('kw1', MAX_BID + 1).valid).toBe(false);
  });

  it('rejects NaN rather than passing it to Amazon', () => {
    expect(validateBidUpdate('kw1', Number.NaN).valid).toBe(false);
  });

  it('reports both problems at once', () => {
    expect(validateBidUpdate('', -1).errors).toHaveLength(2);
  });
});

describe('validateProductTargeting', () => {
  const ids = { campaign_id: 'c1', ad_group_id: 'ag1' };

  it('requires both identifiers', () => {
    const r = validateProductTargeting({});
    expect(r.errors).toContain('campaign_id is required');
    expect(r.errors).toContain('ad_group_id is required');
  });

  it('accepts any ONE of value, category_id or asin as the target', () => {
    expect(validateProductTargeting({ ...ids, value: 'asin=B01' }).valid).toBe(true);
    expect(validateProductTargeting({ ...ids, category_id: '123' }).valid).toBe(true);
    expect(validateProductTargeting({ ...ids, asin: 'B0000000' }).valid).toBe(true);
  });

  it('rejects a payload with no target at all', () => {
    const r = validateProductTargeting(ids);
    expect(r.valid).toBe(false);
    expect(r.errors).toContain('target value (asin or category_id) is required');
  });

  it('treats an empty-string target as absent', () => {
    expect(validateProductTargeting({ ...ids, asin: '' }).valid).toBe(false);
  });
});

describe('enforceBidBoundaries', () => {
  it('clamps to the module bounds', () => {
    expect(enforceBidBoundaries(0)).toBe(MIN_BID);
    expect(enforceBidBoundaries(99_999)).toBe(MAX_BID);
    expect(enforceBidBoundaries(1.5)).toBe(1.5);
  });

  it('honours tighter caller bounds and ignores looser ones', () => {
    expect(enforceBidBoundaries(0.1, 0.5)).toBe(0.5);
    expect(enforceBidBoundaries(0.001, 0.001)).toBe(MIN_BID);
    expect(enforceBidBoundaries(500, undefined, 2)).toBe(2);
  });

  it('rounds to 2 decimals', () => {
    expect(enforceBidBoundaries(0.336)).toBe(0.34);
  });

  it('DRIFT GUARD: is byte-identical to bid-adjustment.enforceBidCap', () => {
    // Two independent copies of the same constants and the same clamp. If this
    // fails, one module's bounds changed and the other did not — meaning two
    // different definitions of a "valid bid" are live at once.
    const inputs: Array<[number, number | undefined, number | undefined]> = [
      [0, undefined, undefined],
      [-5, undefined, undefined],
      [0.019, undefined, undefined],
      [1.5, undefined, undefined],
      [1000, undefined, undefined],
      [99_999, undefined, undefined],
      [0.1, 0.5, undefined],
      [500, undefined, 2],
      [1, 5, 2],
      [0.336, undefined, undefined],
      [1.005, undefined, undefined],
    ];
    for (const [bid, min, max] of inputs) {
      expect(enforceBidBoundaries(bid, min, max), `bid=${bid} min=${min} max=${max}`).toBe(
        enforceBidCap(bid, min, max),
      );
    }
  });

  it('the validators and the clamp agree on what is in range', () => {
    // Anything enforceBidBoundaries leaves untouched must also pass
    // validateBidUpdate — otherwise a clamped value could still be rejected.
    for (const bid of [MIN_BID, 0.5, 1, 99, MAX_BID]) {
      expect(enforceBidBoundaries(bid)).toBe(bid);
      expect(validateBidUpdate('kw1', bid).valid).toBe(true);
    }
  });
});
