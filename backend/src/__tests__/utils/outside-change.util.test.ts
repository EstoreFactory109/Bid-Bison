/**
 * Outside changes: what moved on Amazon since Bid Bison last confirmed it, minus what Bid
 * Bison did itself. The cases follow That Mouse (UK), Oct 2026: bids set to the 25p cap and
 * placements to 0% were changed back overnight by another tool, with nothing in History.
 */
import { describe, expect, it } from 'vitest';
import {
  drifted, explainedByUs, fieldOfEvent, limitBroken, outsideRows, placementField, placementsOf,
  type AccountLimits, type AmazonEvent, type Observed,
} from '../../utils/outside-change.util.js';

const T0 = 1_793_000_000; // last confirmed by a sync
const NOW = T0 + 86_400;
const bid = (o: Partial<Observed> = {}): Observed => ({
  entity_type: 'keyword', entity_id: 'k1', field: 'bid', live: 0.45, stored: 0.25, confirmed_at: T0,
  ad_type: 'SP', campaign_id: 'c1', campaign_name: '[ProductAI] Mice', ...o,
});
const ev = (o: Partial<AmazonEvent>): AmazonEvent => ({ entityType: 'KEYWORD', entityId: 'k1', changeType: 'BID_AMOUNT', previousValue: '0.25', newValue: '0.45', timestamp: (T0 + 3_600) * 1000, ...o });
const limits = (o: Partial<AccountLimits> = {}): AccountLimits => ({
  max_bid: { SP: 0.25, SB: null, SD: null }, max_placement_pct: 0, max_daily_budget: { SP: 20, SB: null, SD: null }, lower_existing: false, ...o,
});

describe('drifted', () => {
  it('finds values that moved, ignoring rounding and anything never confirmed by a sync', () => {
    const rows = [
      bid(),
      bid({ entity_id: 'same', live: 0.25 }),
      bid({ entity_id: 'rounding', live: 0.254 }),
      bid({ entity_id: 'report-seeded', confirmed_at: null }),
      bid({ entity_id: 'no-baseline', stored: null }),
      bid({ entity_id: 'pl', field: 'placement_top', live: 20, stored: 0 }),
      bid({ entity_id: 'pl-round', field: 'placement_top', live: 0.4, stored: 0 }),
    ];
    expect(drifted(rows).map((r) => r.entity_id)).toEqual(['k1', 'pl']);
  });
});

describe('explainedByUs', () => {
  it('a value Bid Bison set itself (rule, Autopilot, B Mate...) is not outside', () => {
    expect(explainedByUs(bid(), [{ entity_id: 'k1', field: 'bid', new_value: 0.45, created_at: T0 + 100 }])).toBe(true);
  });
  it('a different value, another thing, or a change long before the baseline does not explain it', () => {
    expect(explainedByUs(bid(), [{ entity_id: 'k1', field: 'bid', new_value: 0.3, created_at: T0 + 100 }])).toBe(false);
    expect(explainedByUs(bid(), [{ entity_id: 'k2', field: 'bid', new_value: 0.45, created_at: T0 + 100 }])).toBe(false);
    expect(explainedByUs(bid(), [{ entity_id: 'k1', field: 'budget', new_value: 0.45, created_at: T0 + 100 }])).toBe(false);
    expect(explainedByUs(bid(), [{ entity_id: 'k1', field: 'bid', new_value: 0.45, created_at: T0 - 10 * 86_400 }])).toBe(false);
  });
});

describe('fieldOfEvent', () => {
  it('maps the Amazon history change types watched here', () => {
    expect(fieldOfEvent({ entityType: 'KEYWORD', changeType: 'BID_AMOUNT' })).toBe('bid');
    expect(fieldOfEvent({ entityType: 'PRODUCT_TARGETING', changeType: 'BID_AMOUNT' })).toBe('bid');
    expect(fieldOfEvent({ entityType: 'CAMPAIGN', changeType: 'BUDGET_AMOUNT' })).toBe('budget');
    expect(fieldOfEvent({ entityType: 'CAMPAIGN', changeType: 'IN_BUDGET' })).toBeNull();
    expect(fieldOfEvent({ entityType: 'KEYWORD', changeType: 'STATUS' })).toBeNull();
  });
});

describe('outsideRows', () => {
  it("uses Amazon's own times and old/new values, one row per outside edit (03:09, 03:17, 06:14)", () => {
    const events = [
      ev({ previousValue: '0.25', newValue: '0.3', timestamp: (T0 + 3 * 3600 + 9 * 60) * 1000 }),
      ev({ previousValue: '0.3', newValue: '0.4', timestamp: (T0 + 3 * 3600 + 17 * 60) * 1000 }),
      ev({ previousValue: '0.4', newValue: '0.45', timestamp: (T0 + 6 * 3600 + 14 * 60) * 1000 }),
      ev({ entityId: 'other', timestamp: (T0 + 5 * 3600) * 1000 }),
    ];
    const rows = outsideRows(bid(), events, [], T0 - 60, NOW);
    expect(rows.map((r) => [r.at - T0, r.old_value, r.new_value, r.timed])).toEqual([
      [3 * 3600 + 9 * 60, 0.25, 0.3, true], [3 * 3600 + 17 * 60, 0.3, 0.4, true], [6 * 3600 + 14 * 60, 0.4, 0.45, true],
    ]);
  });

  it("leaves out Amazon events that are Bid Bison's own (same value within 15 minutes)", () => {
    const events = [
      ev({ previousValue: '0.3', newValue: '0.25', timestamp: (T0 + 1000) * 1000 }),
      ev({ previousValue: '0.25', newValue: '0.45', timestamp: (T0 + 9000) * 1000 }),
    ];
    const rows = outsideRows(bid(), events, [{ entity_id: 'k1', field: 'bid', new_value: 0.25, created_at: T0 + 1100 }], T0 - 60, NOW);
    expect(rows.map((r) => [r.old_value, r.new_value, r.timed])).toEqual([[0.25, 0.45, true]]);
  });

  it('falls back to one row at the time it was found when the history does not reach the live value', () => {
    const rows = outsideRows(bid(), [ev({ newValue: '0.3' })], [], T0 - 60, NOW);
    expect(rows).toEqual([expect.objectContaining({ at: NOW, old_value: 0.25, new_value: 0.45, timed: false })]);
  });

  it('a day-parted campaign never gets timed rows (its hourly moves are in Amazon history, not in ours)', () => {
    const rows = outsideRows(bid(), [ev({})], [], T0 - 60, NOW, true);
    expect(rows).toEqual([expect.objectContaining({ timed: false, new_value: 0.45 })]);
  });

  it("with no history the old value is Bid Bison's own latest value, else the confirmed one", () => {
    expect(outsideRows(bid(), null, [{ entity_id: 'k1', field: 'bid', new_value: 0.22, created_at: T0 + 50 }], T0 - 60, NOW)[0]!.old_value).toBe(0.22);
    expect(outsideRows(bid(), null, [], T0 - 60, NOW)[0]!.old_value).toBe(0.25);
  });
});

describe('limitBroken', () => {
  it('bids, placements and budgets over the account limits; vCPM bids never', () => {
    expect(limitBroken('bid', 'SP', 0.45, limits())).toBe(0.25);
    expect(limitBroken('bid', 'SP', 0.25, limits())).toBeNull();
    expect(limitBroken('bid', 'SB', 9, limits())).toBeNull();
    expect(limitBroken('bid', 'SB', 9, limits({ max_bid: { SP: null, SB: 1, SD: null } }), true)).toBeNull();
    expect(limitBroken('placement_top', 'SP', 20, limits())).toBe(0);
    expect(limitBroken('placement_top', 'SB', 20, limits())).toBeNull();
    expect(limitBroken('budget', 'SP', 25, limits())).toBe(20);
    expect(limitBroken('budget', 'SP', 20, limits())).toBeNull();
  });
});

describe('placements', () => {
  it('reads SP v3 dynamicBidding; a placement Amazon leaves out is 0%', () => {
    expect(placementsOf({ strategy: 'LEGACY_FOR_SALES', placementBidding: [{ placement: 'PLACEMENT_TOP', percentage: 20 }] })).toEqual({ top: 20, rest: 0, product: 0 });
    expect(placementsOf({ placementBidding: [] })).toEqual({ top: 0, rest: 0, product: 0 });
    expect(placementsOf(undefined)).toBeNull();
    expect(placementField('PLACEMENT_REST_OF_SEARCH')).toBe('placement_rest');
    expect(placementField('SITE_AMAZON_BUSINESS')).toBeNull();
  });
});
