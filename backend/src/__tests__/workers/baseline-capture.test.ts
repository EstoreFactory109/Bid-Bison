/**
 * Tests for baselineFromLog — the mapping from a rule-log row to the write-once record of
 * what an entity was worth before automation touched it.
 *
 * This runs on every successful apply, and whatever it writes is what Undo hands back
 * months later. Two failure modes it has to rule out:
 *
 *   - classifying an entity wrongly, so Undo later sends a portfolio id to the campaigns
 *     endpoint or a targeting clause to the keywords endpoint;
 *   - recording a baseline for something that has no restorable value, which takes the
 *     unique key and blocks the real baseline from ever being written.
 */
import { describe, it, expect } from 'vitest';
import { baselineFromLog } from '../../workers/rule-evaluation.worker.js';

type LogRow = Parameters<typeof baselineFromLog>[0];

const row = (over: Partial<LogRow>): LogRow => ({
  date: '2026-10-07',
  rule_type: 'bid',
  rule_id: 1,
  master_rule_id: 10,
  marketplace_id: 'ATVPDKIKX0DER',
  status: 'success',
  ...over,
} as LogRow);

describe('baselineFromLog — bids', () => {
  it('records a keyword bid against the keyword id', () => {
    const b = baselineFromLog(row({ keyword_id: 'kw-1', keyword_text: 'jeep top', match_type: 'EXACT', old_bid: 0.31 }));
    expect(b).toMatchObject({ entity_type: 'keyword', entity_id: 'kw-1', original_bid: 0.31 });
  });

  it('classifies a targeting-expression clause as a target, not a keyword', () => {
    // Stored with a keyword id but restored through the targets API. Recorded as a keyword,
    // every undo of an auto-targeting campaign would be rejected by Amazon.
    const b = baselineFromLog(row({
      keyword_id: 'kw-2', match_type: 'TARGETING_EXPRESSION_PREDEFINED', old_bid: 0.9,
    }));
    expect(b?.entity_type).toBe('target');
    expect(b?.entity_id).toBe('kw-2');
  });

  it('falls back to the target id when there is no keyword id', () => {
    const b = baselineFromLog(row({ target_id: 't-1', target_text: 'asin="B01"', old_bid: 1.2 }));
    expect(b).toMatchObject({ entity_type: 'target', entity_id: 't-1', original_bid: 1.2 });
  });

  it('carries the context Undo needs to describe the change', () => {
    const b = baselineFromLog(row({
      keyword_id: 'kw-3', keyword_text: 'roof rack', match_type: 'PHRASE', old_bid: 0.44,
      campaign_id: 'c-9', campaign_name: 'Racks — SP', ad_group_id: 'ag-2',
      advertising_type: 'SPONSORED_PRODUCTS',
    }));
    expect(b).toMatchObject({
      campaign_id: 'c-9', campaign_name: 'Racks — SP', ad_group_id: 'ag-2',
      entity_text: 'roof rack', match_type: 'PHRASE', advertising_type: 'SPONSORED_PRODUCTS',
      feature: 'bid',
    });
  });
});

describe('baselineFromLog — budgets', () => {
  it('records a campaign budget against the campaign id', () => {
    const b = baselineFromLog(row({ rule_type: 'budget', campaign_id: 'c-1', old_budget: 25 }));
    expect(b).toMatchObject({ entity_type: 'campaign_budget', entity_id: 'c-1', original_budget: 25 });
  });

  it('honours an explicit portfolio override', () => {
    // The portfolio rule writes the portfolio id into campaign_id, so the row's shape alone
    // cannot tell the two apart — the caller has to say.
    const b = baselineFromLog(row({
      rule_type: 'budget', campaign_id: 'p-7', old_budget: 500, baseline_entity_type: 'portfolio_budget',
    }));
    expect(b?.entity_type).toBe('portfolio_budget');
    expect(b?.entity_id).toBe('p-7');
  });

  it('declines a budget row with no campaign id', () => {
    expect(baselineFromLog(row({ rule_type: 'budget', old_budget: 25 }))).toBeNull();
  });
});

describe('baselineFromLog — states', () => {
  it('records a keyword state', () => {
    const b = baselineFromLog(row({ keyword_id: 'kw-4', old_state: 'ENABLED', new_state: 'PAUSED' }));
    expect(b).toMatchObject({ entity_type: 'keyword_state', entity_id: 'kw-4', original_state: 'ENABLED' });
  });

  it('records a target state for a targeting clause', () => {
    const b = baselineFromLog(row({
      keyword_id: 'kw-5', match_type: 'TARGETING_EXPRESSION', old_state: 'ENABLED',
    }));
    expect(b?.entity_type).toBe('target_state');
  });

  it('records a campaign state when there is no keyword', () => {
    const b = baselineFromLog(row({ campaign_id: 'c-2', old_state: 'ENABLED' }));
    expect(b).toMatchObject({ entity_type: 'campaign_state', entity_id: 'c-2', original_state: 'ENABLED' });
  });

  it('keeps a state baseline distinct from a budget baseline on the same campaign', () => {
    // They share an id and would collide under a single `campaign` key, so whichever rule
    // ran first would silently decide what the other could restore.
    const budget = baselineFromLog(row({ rule_type: 'budget', campaign_id: 'c-3', old_budget: 40 }));
    const state  = baselineFromLog(row({ campaign_id: 'c-3', old_state: 'ENABLED' }));
    expect(budget?.entity_type).not.toBe(state?.entity_type);
    expect(budget?.entity_id).toBe(state?.entity_id);
  });
});

describe('baselineFromLog — nothing to record', () => {
  it('declines a row with no prior value at all', () => {
    // Inventory-guard rows look like this: a decision, an ASIN and a sentence, with no
    // number that was replaced. The guard keeps its own paused_ads state for its own undo.
    expect(baselineFromLog(row({ asin: 'B01', display_change_text: 'Would pause ads' }))).toBeNull();
  });

  it('declines a bid row with no entity id', () => {
    expect(baselineFromLog(row({ old_bid: 0.5 }))).toBeNull();
  });
});
