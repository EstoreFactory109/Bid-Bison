/**
 * Tests for the History page's per-change undo rules.
 *
 * The rules decide whether a seller gets an Undo button and, when they press it, which value
 * goes back to Amazon through which endpoint. Mistakes here are invisible until the day
 * someone relies on them, so every refusal reason and every routing case is pinned.
 */
import { describe, it, expect } from 'vitest';
import { cantUndoReason, asCandidate, doneMessage, resolveUndoValue, UndoRefused } from '../../services/change-undo.service.js';
import { routeKey } from '../../services/change-history.service.js';
import { timelineKey, type ChangeEventRow } from '../../repositories/change-event.repository.js';

const row = (over: Partial<ChangeEventRow>): ChangeEventRow => ({
  id: 10,
  marketplace_id: 'ATVPDKIKX0DER',
  ad_type: 'SP',
  entity_type: 'keyword',
  entity_id: 'kw-1',
  entity_label: 'running shoes',
  match_type: 'EXACT',
  campaign_id: 'c-1',
  campaign_name: 'Shoes',
  ad_group_id: 'ag-1',
  ad_group_name: 'Shoes AG',
  field: 'bid',
  old_value: '0.5',
  new_value: '0.65',
  source: 'you',
  source_id: null,
  source_name: null,
  status: 'done',
  undo_of_id: null,
  undone_by_id: null,
  undone_at: null,
  created_at: 1_760_000_000,
  ...over,
});

describe('cantUndoReason', () => {
  it('allows the newest bid change', () => {
    expect(cantUndoReason(row({}), 10)).toBeNull();
  });

  it('refuses when the same thing changed again later', () => {
    expect(cantUndoReason(row({}), 11)).toMatch(/changed again later/);
  });

  it('refuses a change already undone', () => {
    expect(cantUndoReason(row({ status: 'undone' }), 10)).toMatch(/Already undone/);
  });

  it('refuses old records copied from the log (no entity id)', () => {
    expect(cantUndoReason(row({ entity_id: null, source: 'rule' }), undefined)).toMatch(/old record/);
  });

  it('refuses removed things, which Amazon cannot bring back', () => {
    expect(cantUndoReason(row({ entity_type: 'negative_keyword', field: 'removed', old_value: null, new_value: null }), 10))
      .toMatch(/removed things/);
    expect(cantUndoReason(row({ field: 'state', old_value: 'ENABLED', new_value: 'ARCHIVED' }), 10))
      .toMatch(/removed things/);
  });

  it('leaves stock-guard pauses to the stock guard', () => {
    expect(cantUndoReason(row({ source: 'stock_guard', entity_type: 'product_ad', field: 'state', old_value: 'ENABLED', new_value: 'PAUSED' }), 10))
      .toMatch(/stock comes back/);
  });

  it('sends schedule changes to the Day Parting page', () => {
    expect(cantUndoReason(row({ entity_type: 'schedule', field: 'schedule', old_value: null, new_value: 'off' }), 10))
      .toMatch(/Day Parting/);
  });

  it('refuses a value change with no recorded "before"', () => {
    expect(cantUndoReason(row({ old_value: null }), 10)).toMatch(/what it was before/);
  });

  it('allows undoing an added keyword or negative even though there is no "before"', () => {
    expect(cantUndoReason(row({ field: 'created', old_value: null }), 10)).toBeNull();
    expect(cantUndoReason(row({ entity_type: 'negative_keyword', field: 'created', old_value: null, new_value: null }), 10)).toBeNull();
  });

  it('refuses kinds of change it cannot reverse', () => {
    expect(cantUndoReason(row({ entity_type: 'campaign', field: 'bid' }), 10)).toMatch(/cannot be undone/);
  });
});

describe('timelineKey', () => {
  it('treats "added" and "paused/enabled" as one switch', () => {
    // Pausing a keyword Bid Bison added is a newer change to the switch undoing the add flips.
    expect(timelineKey('keyword', 'k1', 'created')).toBe(timelineKey('keyword', 'k1', 'state'));
    expect(timelineKey('keyword', 'k1', 'bid')).not.toBe(timelineKey('keyword', 'k1', 'state'));
  });
});

describe('asCandidate → routeKey', () => {
  it('routes an SP keyword bid to the SP keyword endpoint with the OLD bid', () => {
    const c = asCandidate(row({}), 'bid', '0.5');
    expect(routeKey(c, 'bid')).toBe('SP_KEYWORD_BID');
    expect(c.original_bid).toBe(0.5);
  });

  it('routes an SP target bid to the targets endpoint', () => {
    expect(routeKey(asCandidate(row({ entity_type: 'target', match_type: 'ASIN_SAME_AS' }), 'bid', '1'), 'bid')).toBe('SP_TARGET_BID');
  });

  it('routes SB and SD bids by ad type', () => {
    expect(routeKey(asCandidate(row({ ad_type: 'SB' }), 'bid', '1'), 'bid')).toBe('SB_KEYWORD_BID');
    expect(routeKey(asCandidate(row({ ad_type: 'SD', entity_type: 'target' }), 'bid', '1'), 'bid')).toBe('SD_TARGET_BID');
  });

  it('routes campaign and portfolio budgets', () => {
    expect(routeKey(asCandidate(row({ entity_type: 'campaign', field: 'budget' }), 'budget', '20'), 'budget')).toBe('SP_CAMPAIGN_BUDGET');
    expect(routeKey(asCandidate(row({ entity_type: 'portfolio', field: 'budget' }), 'budget', '20'), 'budget')).toBe('PORTFOLIO_BUDGET');
  });

  it('routes states for keywords, targets and campaigns', () => {
    expect(routeKey(asCandidate(row({ field: 'state' }), 'state', 'paused'), 'state')).toBe('SP_KEYWORD_STATE');
    expect(routeKey(asCandidate(row({ entity_type: 'target', field: 'state' }), 'state', 'PAUSED'), 'state')).toBe('SP_TARGET_STATE');
    expect(routeKey(asCandidate(row({ entity_type: 'campaign', ad_type: 'SB', field: 'state' }), 'state', 'ENABLED'), 'state')).toBe('SB_CAMPAIGN_STATE');
    expect(asCandidate(row({ field: 'state' }), 'state', 'paused').original_state).toBe('PAUSED');
  });
});

describe('doneMessage', () => {
  it('names the value that came back', () => {
    expect(doneMessage(row({}), '$')).toBe('Done! The bid is $0.50 again.');
    expect(doneMessage(row({ entity_type: 'campaign', field: 'budget', old_value: '20' }), '$')).toBe('Done! The budget is $20.00 again.');
    expect(doneMessage(row({ field: 'state', old_value: 'PAUSED', new_value: 'ENABLED' }), '$')).toBe('Done! It is paused again.');
    expect(doneMessage(row({ field: 'created', old_value: null }), '$')).toMatch(/paused/);
    expect(doneMessage(row({ entity_type: 'negative_keyword', field: 'created' }), '$')).toMatch(/removed/);
  });
});

describe('resolveUndoValue — first / last / typed', () => {
  const limits = { min: 0.02, decimals: 2 };
  const bid = { field: 'bid', old_value: '0.5' };

  it('last is the value just before this change', () => {
    expect(resolveUndoValue(bid, { mode: 'last' }, '0.3', limits)).toBe('0.5');
  });

  it('first is the very first known value', () => {
    expect(resolveUndoValue(bid, { mode: 'first' }, '0.3', limits)).toBe('0.3');
    expect(() => resolveUndoValue(bid, { mode: 'first' }, null, limits)).toThrow(UndoRefused);
  });

  it('a typed value is rounded to the currency and checked', () => {
    expect(resolveUndoValue(bid, { mode: 'custom', value: 0.456 }, null, limits)).toBe('0.46');
    expect(() => resolveUndoValue(bid, { mode: 'custom', value: 0 }, null, limits)).toThrow(/bigger than 0/);
    expect(() => resolveUndoValue(bid, { mode: 'custom', value: 0.01 }, null, limits)).toThrow(/lower than/);
    expect(() => resolveUndoValue(bid, { mode: 'custom', value: 5000 }, null, limits)).toThrow(/too big/);
    expect(() => resolveUndoValue({ field: 'budget', old_value: '20' }, { mode: 'custom', value: 0.5 }, null, limits)).toThrow(/lower than 1/);
  });

  it('on/off changes ignore the choice', () => {
    expect(resolveUndoValue({ field: 'state', old_value: 'ENABLED' }, { mode: 'custom', value: 3 }, null, limits)).toBe('ENABLED');
  });

  it('says "now" for a chosen value and "again" for the old one', () => {
    expect(doneMessage(row({}), '$', '0.30')).toBe('Done! The bid is now $0.30.');
    expect(doneMessage(row({}), '$', '0.5')).toBe('Done! The bid is $0.50 again.');
  });
});
