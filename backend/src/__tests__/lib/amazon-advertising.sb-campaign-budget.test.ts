/**
 * SB v4 campaign updates take the budget as a plain number. The SP-style
 * { budgetType, budget } object is refused with 400 "Start of structure or map found where
 * not expected" (probed live on account 192, Dec 2026), which silently broke SB budget edits,
 * undo and the Autopilot monthly budget pacer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AmazonAdvertisingClient } from '../../lib/amazon-advertising.client.js';

let client: AmazonAdvertisingClient;
let sent: any;

beforeEach(() => {
  client = new AmazonAdvertisingClient('esf_db_test', 'ATVPDKIKX0DER', 'p1');
  sent = null;
  (client as any).put = vi.fn(async (_path: string, body: any) => {
    sent = body;
    return { campaigns: { success: body.campaigns.map((c: any, i: number) => ({ index: i, campaignId: c.campaignId })), error: [] } };
  });
});

describe('bulkUpdateSBCampaigns budget', () => {
  it('sends the budget as a number', async () => {
    await client.bulkUpdateSBCampaigns([{ campaignId: '1', budget: { budgetType: 'DAILY', budget: 12.5 } }]);
    expect(sent.campaigns[0]).toEqual({ campaignId: '1', budget: 12.5 });
  });

  it('leaves the budget out when none is given', async () => {
    await client.bulkUpdateSBCampaigns([{ campaignId: '1', state: 'PAUSED' }]);
    expect(sent.campaigns[0]).toEqual({ campaignId: '1', state: 'PAUSED' });
  });
});
