/** Prompt v2 Phase 2: the campaign request built for a proposal (services/autopilot-levers.service.ts). */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../services/advertising.service.js', () => ({ advertisingService: {} }));
vi.mock('../../repositories/autopilot.repository.js', () => ({ autopilotRepository: {} }));
vi.mock('../../services/subscription-pause-gate.service.js', () => ({ subscriptionPauseGate: { isPaused: async () => false } }));

const { autopilotLeversService, leversLive, AUTOPILOT_CAMPAIGN_PREFIX } = await import('../../services/autopilot-levers.service.js');

describe('campaignBody', () => {
  it('builds an AUTO campaign with the product ad only', () => {
    const b = autopilotLeversService.campaignBody({ asin: 'B0AAAAAAAA', type: 'AUTO', seeds: [], dailyBudget: 20, reason: '' }, 'ATVPDKIKX0DER', 'SKU-1', 0.5);
    expect(b.campaign_data).toMatchObject({ name: `${AUTOPILOT_CAMPAIGN_PREFIX} | B0AAAAAAAA | Auto`, targeting_type: 'AUTO', daily_budget: 20 });
    expect(b.ad_groups_data[0]).toMatchObject({ default_bid: 0.5, product_ads: [{ asin: 'B0AAAAAAAA', sku: 'SKU-1' }], keyword_targeting: [], product_targeting: [] });
  });

  it('builds EXACT keywords and product targets from the seeds', () => {
    const e = autopilotLeversService.campaignBody({ asin: 'B0AAAAAAAA', type: 'EXACT', seeds: ['soft top'], dailyBudget: 20, reason: '' }, 'M', 'S', 0.4);
    expect(e.campaign_data.targeting_type).toBe('MANUAL');
    expect(e.ad_groups_data[0]!.keyword_targeting).toEqual([{ keyword: 'soft top', match_type: 'EXACT', bid: 0.4 }]);
    const t = autopilotLeversService.campaignBody({ asin: 'B0AAAAAAAA', type: 'PRODUCT_TARGET', seeds: ['B0XXXXXXXX'], dailyBudget: 20, reason: '' }, 'M', 'S', 0.4);
    expect(t.ad_groups_data[0]!.product_targeting).toEqual([{ expression_type: 'asinSameAs', expression_value: 'B0XXXXXXXX', bid: 0.4 }]);
  });
});

describe('practice mode', () => {
  it('is on unless AUTOPILOT_LEVERS_LIVE is "true"', () => {
    const before = process.env['AUTOPILOT_LEVERS_LIVE'];
    delete process.env['AUTOPILOT_LEVERS_LIVE'];
    expect(leversLive()).toBe(false);
    process.env['AUTOPILOT_LEVERS_LIVE'] = 'true';
    expect(leversLive()).toBe(true);
    if (before === undefined) delete process.env['AUTOPILOT_LEVERS_LIVE']; else process.env['AUTOPILOT_LEVERS_LIVE'] = before;
  });

  it('refuses to create a campaign in practice mode', async () => {
    delete process.env['AUTOPILOT_LEVERS_LIVE'];
    await expect(autopilotLeversService.createProposedCampaign('1', 'db', 1, 0, null)).rejects.toThrow('practice mode');
  });
});
