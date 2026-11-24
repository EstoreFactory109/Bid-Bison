/**
 * Autopilot's harvest campaigns (ad expert, Nov 2026): the pure parts.
 *   - the daily budget formula (30-day spend / 30 x 1.5, at least 10, held at the account max);
 *   - which parent product a winner belongs to, and which children sold;
 *   - where a winner goes (existing / create / fallback with or without a suggestion);
 *   - the env switch and the mode; the waste threshold 2 / conversion rate.
 */
import { describe, expect, it } from 'vitest';
import {
  HARVEST_CAMPAIGN_CREATED_KIND,
  HARVEST_CAMPAIGN_SUGGESTED_KIND,
  harvestCampaignBudget,
  harvestCampaignCreatedMessage,
  harvestCampaignMode,
  harvestCampaignName,
  harvestCampaignSuggestedMessage,
  harvestCampaignsEnabled,
  parentForWinner,
  parentOf,
  routeAutoWinner,
  wasteNegativeMinClicks,
  type HarvestCampaignRef,
} from '../../utils/harvest-campaign.util.js';

describe('harvestCampaignBudget', () => {
  it('is the 30-day spend / 30 x 1.5', () => {
    expect(harvestCampaignBudget(600)).toBe(30);
    expect(harvestCampaignBudget(301)).toBe(15.05);
  });
  it('never under 10 a day', () => {
    expect(harvestCampaignBudget(0)).toBe(10);
    expect(harvestCampaignBudget(100)).toBe(10);
    expect(harvestCampaignBudget(Number.NaN)).toBe(10);
  });
  it('held at the account max daily budget, which wins over the minimum', () => {
    expect(harvestCampaignBudget(3000, { maxDailyBudget: 50 })).toBe(50);
    expect(harvestCampaignBudget(0, { maxDailyBudget: 5 })).toBe(5);
    expect(harvestCampaignBudget(600, { maxDailyBudget: null })).toBe(30);
  });
  it('rounds to the currency (whole yen)', () => {
    expect(harvestCampaignBudget(601, { decimals: 0 })).toBe(30);
  });
});

describe('parent grouping', () => {
  const parents = new Map([['B0CHILD0001', 'B0PARENT01'], ['B0CHILD0002', 'B0PARENT01'], ['B0CHILD0003', 'B0PARENT02']]);

  it('a child with no known parent is its own parent', () => {
    expect(parentOf('b0lonely001', parents)).toBe('B0LONELY001');
    expect(parentOf('B0CHILD0001', parents)).toBe('B0PARENT01');
  });

  it('the parent with the most sales wins, and only its children that sold are kept', () => {
    expect(parentForWinner([
      { asin: 'B0CHILD0001', sales: 30 },
      { asin: 'B0CHILD0002', sales: 0 },
      { asin: 'B0CHILD0003', sales: 20 },
    ], parents)).toEqual({ parent: 'B0PARENT01', children: ['B0CHILD0001'] });
  });

  it('children of one parent add up against another parent', () => {
    expect(parentForWinner([
      { asin: 'B0CHILD0001', sales: 15 },
      { asin: 'B0CHILD0002', sales: 10 },
      { asin: 'B0CHILD0003', sales: 20 },
    ], parents)).toEqual({ parent: 'B0PARENT01', children: ['B0CHILD0001', 'B0CHILD0002'] });
  });

  it('nothing sold: every advertised child of the chosen parent', () => {
    expect(parentForWinner([{ asin: 'B0CHILD0002', sales: 0 }, { asin: 'B0CHILD0001', sales: 0 }], parents))
      .toEqual({ parent: 'B0PARENT01', children: ['B0CHILD0001', 'B0CHILD0002'] });
  });

  it('null when nothing is known', () => {
    expect(parentForWinner([], parents)).toBeNull();
  });
});

describe('routeAutoWinner (destination choice)', () => {
  const ref = (over: Partial<HarvestCampaignRef> = {}): HarvestCampaignRef => ({
    parentAsin: 'B0PARENT01', campaignId: 'h1', campaignName: harvestCampaignName('B0PARENT01'),
    keywordAdGroupId: 'kwag', targetAdGroupId: 'tgag', asins: ['B0CHILD0001'], state: 'ENABLED', ...over,
  });

  it('off: always today\'s routing, never a suggestion', () => {
    expect(routeAutoWinner('off', ref(), 'keyword')).toEqual({ to: 'fallback', suggest: false });
    expect(routeAutoWinner('off', null, 'keyword')).toEqual({ to: 'fallback', suggest: false });
  });

  it('an existing harvest campaign wins in both modes, in the ad group of the right kind', () => {
    expect(routeAutoWinner('create', ref(), 'keyword')).toEqual({ to: 'harvest', adGroupId: 'kwag' });
    expect(routeAutoWinner('suggest', ref(), 'asin')).toEqual({ to: 'harvest', adGroupId: 'tgag' });
    expect(routeAutoWinner('suggest', ref({ state: null }), 'keyword')).toEqual({ to: 'harvest', adGroupId: 'kwag' });
  });

  it('missing: "Do it for me" creates it, "Ask me first" falls back and suggests it', () => {
    expect(routeAutoWinner('create', null, 'keyword')).toEqual({ to: 'create' });
    expect(routeAutoWinner('suggest', undefined, 'keyword')).toEqual({ to: 'fallback', suggest: true });
  });

  it('an archived one counts as missing', () => {
    expect(routeAutoWinner('create', ref({ state: 'ARCHIVED' }), 'keyword')).toEqual({ to: 'create' });
  });

  it('a paused one (the seller paused it) is left alone and not recreated', () => {
    expect(routeAutoWinner('create', ref({ state: 'PAUSED' }), 'keyword')).toEqual({ to: 'fallback', suggest: false });
  });

  it('an ad group Amazon refused: fallback for that kind only', () => {
    expect(routeAutoWinner('create', ref({ targetAdGroupId: null }), 'asin')).toEqual({ to: 'fallback', suggest: false });
    expect(routeAutoWinner('create', ref({ targetAdGroupId: null }), 'keyword')).toEqual({ to: 'harvest', adGroupId: 'kwag' });
  });
});

describe('switch and mode', () => {
  it('the env flag is off unless exactly true', () => {
    expect(harvestCampaignsEnabled({})).toBe(false);
    expect(harvestCampaignsEnabled({ AUTOPILOT_HARVEST_CAMPAIGNS: 'false' })).toBe(false);
    expect(harvestCampaignsEnabled({ AUTOPILOT_HARVEST_CAMPAIGNS: '1' })).toBe(false);
    expect(harvestCampaignsEnabled({ AUTOPILOT_HARVEST_CAMPAIGNS: ' TRUE ' })).toBe(true);
  });

  it('create only for Autopilot\'s rule on "Do it for me" in a live run', () => {
    const m = (over: Partial<Parameters<typeof harvestCampaignMode>[0]>) =>
      harvestCampaignMode({ enabled: true, autopilotRule: true, autopilotMode: 'auto', live: true, ...over });
    expect(m({})).toBe('create');
    expect(m({ autopilotMode: 'suggest' })).toBe('suggest');
    expect(m({ live: false })).toBe('suggest');
    expect(m({ enabled: false })).toBe('off');
    expect(m({ autopilotRule: false })).toBe('off');
  });
});

describe('wasteNegativeMinClicks (2 / conversion rate, at least the current minimum)', () => {
  it('raises the minimum on an account that converts slowly', () => {
    expect(wasteNegativeMinClicks(15, 0.05)).toBe(40);
    expect(wasteNegativeMinClicks(15, 0.03)).toBe(67);
  });
  it('never lowers it', () => {
    expect(wasteNegativeMinClicks(15, 0.25)).toBe(15);
  });
  it('unknown or impossible conversion rate keeps the minimum', () => {
    expect(wasteNegativeMinClicks(15, null)).toBe(15);
    expect(wasteNegativeMinClicks(15, 0)).toBe(15);
    expect(wasteNegativeMinClicks(15, 3)).toBe(15);
  });
});

describe('names and diary lines', () => {
  it('a recognisable name, and short diary kinds', () => {
    expect(harvestCampaignName('b0parent01')).toBe('BB Harvest | B0PARENT01 | Exact');
    expect(HARVEST_CAMPAIGN_CREATED_KIND.length).toBeLessThanOrEqual(32);
    expect(HARVEST_CAMPAIGN_SUGGESTED_KIND.length).toBeLessThanOrEqual(32);
  });
  it('seller-facing lines have no em dash', () => {
    const a = harvestCampaignCreatedMessage({ campaignName: 'BB Harvest | B0P | Exact', parentAsin: 'B0P', keywords: 3, budget: 12.5, currency: '£' });
    expect(a).toBe('Created harvest campaign "BB Harvest | B0P | Exact" for parent ASIN B0P with 3 keywords, budget £12.5/day.');
    const b = harvestCampaignSuggestedMessage({ parents: ['B01', 'B02', 'B03', 'B04'], terms: 5 });
    expect(b).toMatch(/B01, B02, B03 and 1 more/);
    expect(`${a}${b}`).not.toMatch(/—/);
  });
});
