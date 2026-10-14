/**
 * Tests for changeFromLog — how an applied-rule log row becomes a History entry.
 */
import { describe, it, expect } from 'vitest';
import { changeFromLog } from '../../workers/rule-evaluation.worker.js';

type LogRow = Parameters<typeof changeFromLog>[0];
const row = (over: Partial<LogRow>): LogRow => ({
  date: '2026-10-07', rule_type: 'bid', rule_id: 1, master_rule_id: 10,
  marketplace_id: 'M1', status: 'success', ...over,
} as LogRow);

describe('changeFromLog', () => {
  it('records nothing for previews and failures', () => {
    expect(changeFromLog(row({ status: 'dry_run', keyword_id: 'k', old_bid: 1, new_bid: 2 }))).toBeNull();
    expect(changeFromLog(row({ status: 'failed', keyword_id: 'k', old_bid: 1, new_bid: 2 }))).toBeNull();
  });

  it('records a keyword bid with its rule', () => {
    expect(changeFromLog(row({ keyword_id: 'k', keyword_text: 'shoes', match_type: 'EXACT', old_bid: 0.5, new_bid: 0.65 })))
      .toMatchObject({ entity_type: 'keyword', entity_id: 'k', field: 'bid', old_value: 0.5, new_value: 0.65, source: 'rule', source_id: 10 });
  });

  it('records a targeting clause as a target', () => {
    expect(changeFromLog(row({ keyword_id: 't', match_type: 'TARGETING_EXPRESSION_PREDEFINED', old_bid: 1, new_bid: 2 }))?.entity_type)
      .toBe('target');
  });

  it('records campaign and portfolio budgets', () => {
    expect(changeFromLog(row({ campaign_id: 'c', old_budget: 10, new_budget: 12 })))
      .toMatchObject({ entity_type: 'campaign', field: 'budget' });
    expect(changeFromLog(row({ campaign_id: 'p', old_budget: 10, new_budget: 12, baseline_entity_type: 'portfolio_budget' })))
      .toMatchObject({ entity_type: 'portfolio', campaign_id: null });
  });

  it('records state changes', () => {
    expect(changeFromLog(row({ campaign_id: 'c', old_state: 'ENABLED', new_state: 'PAUSED' })))
      .toMatchObject({ entity_type: 'campaign', field: 'state', old_value: 'ENABLED', new_value: 'PAUSED' });
  });

  it('records the stock guard as its own source, direction from its sentence', () => {
    expect(changeFromLog(row({ asin: 'B0X', target_id: 'ad1', display_change_text: 'Pause ad (low stock): 3 days' })))
      .toMatchObject({ source: 'stock_guard', entity_type: 'product_ad', old_value: 'ENABLED', new_value: 'PAUSED' });
    expect(changeFromLog(row({ asin: 'B0X', target_id: 'ad1', display_change_text: 'Re-enable ad (stock recovered): x' })))
      .toMatchObject({ new_value: 'ENABLED' });
  });
});
