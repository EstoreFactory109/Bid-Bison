/**
 * The SD bid rule never sends a bid for a target whose ad group has an Amazon cost control
 * rule on (Amazon sets it and refuses every change; master 44 on That Mouse failed every run).
 * Those targets are skipped like vCPM ones and counted in the log line; a refusal Amazon
 * gives for that reason flags the ad group so the next run skips it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const query = vi.fn(async (sql: string, _p: unknown[] = []) => {
  const s = norm(sql);
  if (s.includes('FROM master_rule_data WHERE')) {
    return [[{ id: 1, name: 'SD bids', rule_type: 'bid', rule_mode: null, description: JSON.stringify({ ad_type: 'SPONSORED_DISPLAY' }), campaign_list: '{"c1":"TCYM"}' }]];
  }
  if (s.includes('FROM rule_management WHERE')) {
    return [[{
      id: 11, rule_type: 'bid', criteria: JSON.stringify([{ attribute: 'clicks', operator: '>', value: 0 }]),
      bid_change_type: 'INCREASE', bid_value: 10, bid_value_type: 'PERCENTAGE', campaign_list: '{"c1":"TCYM"}', time_periods: null,
    }]];
  }
  if (s.startsWith('SELECT keyword_id, MAX(keyword_bid) AS bid FROM all_targeting_list')) {
    return [[{ keyword_id: 'tCtl', bid: 0.28 }, { keyword_id: 'tFree', bid: 0.3 }]];
  }
  if (s.includes('FROM sd_targeting_report t')) {
    const row = (id: string, ag: string): Row => ({
      targeting_id: id, target_text: 'asin="B0"', campaign_id: 'c1', campaign_name: 'TCYM', ad_group_id: ag, ad_group_name: 'TCYM Display',
      impressions: 100, clicks: 5, spend: 1, sales: 10, orders: 1, dpv: 3, acos: 10, roas: 10, cpc: 0.2, ctr: 5, cvr: 20, cost_per_dpv: 0.3,
    });
    return [[row('tCtl', '359830693847051'), row('tFree', 'g2')]];
  }
  return [[], []];
});
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query: (s: string, p?: unknown[]) => query(s, p) }) }));

const bulkUpdateSdTargetBids = vi.fn();
vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: class {
    constructor(_db: string, _marketplace: string) {}
    bulkUpdateSdTargetBids = bulkUpdateSdTargetBids;
  },
}));
vi.mock('../../repositories/max-bid.repository.js', () => ({ maxBidResolver: async () => () => null, learnedMinBids: async () => ({}) }));
const controlledAdGroups = vi.fn();
const markControlled = vi.fn();
vi.mock('../../repositories/sd-bid-control.repository.js', () => ({
  sdBidControlRepository: {
    controlledAdGroups: (...a: unknown[]) => controlledAdGroups(...a),
    markControlled: (...a: unknown[]) => markControlled(...a),
  },
}));

const { runRuleEvaluation } = await import('../../workers/rule-evaluation.worker.js');
const { logger } = await import('../../utils/logger.js');

const job = { userId: '192', dbName: 'esf_db_test', marketplaceId: 'A1F83G8C2ARO7P', mode: 'live', masterRuleId: 1 } as never;
const sdLog = () => vi.mocked(logger.info).mock.calls.map((c) => String(c[0])).find((m) => m.startsWith('rule-eval(SD)')) ?? '';

beforeEach(() => {
  markControlled.mockResolvedValue(undefined);
  bulkUpdateSdTargetBids.mockImplementation(async (u: Array<{ targetId: string }>) => u.map((x) => ({ code: 'SUCCESS', targetId: x.targetId })));
});

describe('SD bid rule and Amazon-set bids', () => {
  it('skips targets in a flagged ad group, counted in the log, never sent', async () => {
    controlledAdGroups.mockResolvedValue(new Map([['359830693847051', 0.15]]));
    await runRuleEvaluation(job);
    const sent = bulkUpdateSdTargetBids.mock.calls.flatMap((c) => (c[0] as Array<{ targetId: string }>).map((u) => u.targetId));
    expect(sent).toEqual(['tFree']);
    expect(sdLog()).toContain('skippedAmazonSetsBid=1 (ad group has an Amazon cost control rule on)');
  });

  it("flags the ad group from Amazon's refusal", async () => {
    controlledAdGroups.mockResolvedValue(new Map());
    bulkUpdateSdTargetBids.mockImplementation(async (u: Array<{ targetId: string }>) => u.map((x) => (x.targetId === 'tCtl'
      ? { code: 'INVALID_ARGUMENT', targetId: x.targetId, details: 'Cannot update bid for this targeting clause when the ad group has an enabled optimization rule.' }
      : { code: 'SUCCESS', targetId: x.targetId })));
    await runRuleEvaluation(job);
    expect(markControlled).toHaveBeenCalledWith('esf_db_test', 'A1F83G8C2ARO7P', [{ adGroupId: '359830693847051', campaignId: 'c1' }]);
    expect(sdLog()).toContain('skippedAmazonSetsBid=0');
  });
});
