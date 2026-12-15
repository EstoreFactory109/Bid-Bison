/**
 * Tests for the History page's per-change undo rules.
 *
 * The rules decide whether a seller gets an Undo button and, when they press it, which value
 * goes back to Amazon through which endpoint. Mistakes here are invisible until the day
 * someone relies on them, so every refusal reason and every routing case is pinned.
 */
import { describe, it, expect } from 'vitest';
import { cantUndoReason, asCandidate, doneMessage, plainNames } from '../../services/change-undo.service.js';
import { noEmDash } from '../../utils/plain-text.util.js';
import { afterWindow } from '../../services/change-effect.service.js';
import { getPresetByName } from '../../config/rule-presets.js';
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

describe('undo is one step back', () => {
  it('always names the value from just before the change', () => {
    expect(doneMessage(row({}), '$')).toBe('Done! The bid is $0.50 again.');
  });
});

describe('afterWindow, the days a change is measured over', () => {
  const today = new Date(Date.UTC(2026, 9, 15));
  const at = (y: number, m: number, d: number) => Date.UTC(y, m, d, 10) / 1000;

  it('runs from the day after the change to yesterday for the newest change', () => {
    expect(afterWindow(at(2026, 9, 5), null, today)).toEqual({ from: '2026-10-06', to: '2026-10-14', days: 9 });
  });

  it('stops the day before the next change, so a later change is never credited to this one', () => {
    expect(afterWindow(at(2026, 9, 1), at(2026, 9, 8), today)).toEqual({ from: '2026-10-02', to: '2026-10-07', days: 6 });
  });

  it('has no days for a change made today or yesterday', () => {
    expect(afterWindow(at(2026, 9, 14), null, today).days).toBe(0);
    expect(afterWindow(at(2026, 9, 15), null, today).days).toBe(0);
  });

  it('stops at the newest reported day, so days not in yet are not read as no clicks', () => {
    expect(afterWindow(at(2026, 9, 5), null, today, '2026-10-12')).toEqual({ from: '2026-10-06', to: '2026-10-12', days: 7 });
    // Report not in yet for any day after the change: too soon, not "0 clicks".
    expect(afterWindow(at(2026, 9, 12), null, today, '2026-10-12').days).toBe(0);
    // A report newer than yesterday never stretches the window; unknown = yesterday.
    expect(afterWindow(at(2026, 9, 5), null, today, '2026-10-20').to).toBe('2026-10-14');
    expect(afterWindow(at(2026, 9, 5), at(2026, 9, 9), today, '2026-10-12').to).toBe('2026-10-08');
  });
});

describe('undoing a strategy change', () => {
  it('finds the old strategy even under its older, em-dash name', () => {
    expect(getPresetByName('Maintain ACoS — Set the Cruise Control')?.key).toBe('maintain_acos');
    expect(getPresetByName('Reduce ACoS, Tighten the Belt')?.key).toBe('reduce_acos');
    expect(getPresetByName('Something else')).toBeUndefined();
  });

  it('can be undone when it is the newest switch, and says where it went back to', () => {
    const r = row({ entity_type: 'strategy', field: 'strategy', entity_id: '9',
      old_value: 'Maintain ACoS — Set the Cruise Control', new_value: 'Reduce ACoS — Tighten the Belt' });
    expect(cantUndoReason(r, r.id)).toBeNull();
    expect(cantUndoReason(r, r.id + 1)).toMatch(/changed again later/);
    expect(doneMessage(r, '$')).toMatch(/back on "Maintain ACoS/);
  });

  it('refuses when the old strategy cannot be recognised', () => {
    const r = row({ entity_type: 'strategy', field: 'strategy', entity_id: '9', old_value: 'Old custom name', new_value: 'Reduce ACoS' });
    expect(cantUndoReason(r, r.id)).toMatch(/can't tell which strategy/);
  });
});

describe('no em dashes in what a seller reads', () => {
  it('turns old strategy names into plain hyphens, leaving seller names alone', () => {
    expect(noEmDash('Reduce ACoS — Tighten the Belt · 100 campaigns')).toBe('Reduce ACoS - Tighten the Belt · 100 campaigns');
    const r = plainNames(row({ entity_type: 'strategy', field: 'strategy', entity_label: 'A — B', old_value: 'C — D', new_value: 'E' }));
    expect([r.entity_label, r.old_value, r.new_value]).toEqual(['A - B', 'C - D', 'E']);
    // A keyword the seller named with a dash keeps it.
    expect(plainNames(row({ entity_label: 'shoes — red' })).entity_label).toBe('shoes — red');
  });
});

describe('campaign renames', () => {
  const renamed = row({ entity_type: 'campaign', entity_id: 'c-1', entity_label: 'New name', field: 'name', old_value: 'Old name', new_value: 'New name' });

  it('can be undone like a budget or on/off change', () => {
    expect(cantUndoReason(renamed, 10)).toBeNull();
  });

  it('says the old name is back', () => {
    expect(doneMessage(renamed, '$')).toBe('Done! It is called "Old name" again.');
  });
});

describe('placement changes', () => {
  // That Mouse, Dec 2026: "AI placement tuning" rows all said "Can't undo".
  const tuned = row({ entity_type: 'campaign', entity_id: 'c-1', field: 'placement_top', old_value: '0', new_value: '10', source: 'rule', source_name: 'AI placement tuning' });

  it('can be undone, one step back', () => {
    expect(cantUndoReason(tuned, 10)).toBeNull();
    expect(doneMessage(tuned, '£')).toBe('Done! The Top of Search adjustment is 0% again.');
  });

  it('still refuses when the old value was never read', () => {
    expect(cantUndoReason(row({ ...tuned, old_value: null }), 10)).toMatch(/don't know what it was before/);
  });
});
