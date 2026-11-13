/**
 * Bid edits on SD targets whose ad group has an Amazon cost control rule on: Amazon sets the
 * bid and refuses any change, so they are refused here without calling Amazon (the page gets
 * a 422 with the reason), and Amazon's own refusal flags the ad group for next time.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const bulkUpdateSdTargetBids = vi.fn();
const bulkUpdateKeywordBids = vi.fn();
vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: class {
    constructor(_db: string, _marketplace: string) {}
    bulkUpdateSdTargetBids = bulkUpdateSdTargetBids;
    bulkUpdateKeywordBids = bulkUpdateKeywordBids;
  },
}));
vi.mock('../../repositories/tenant-lookup.repository.js', () => ({ requireTenantDbName: vi.fn(async () => 'esf_db_test') }));
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query: vi.fn(async () => [[], []]) }) }));

const targets = vi.fn();
vi.mock('../../repositories/change-event.repository.js', () => ({ changeEventRepository: { targets: (...a: unknown[]) => targets(...a) } }));
vi.mock('../../repositories/max-bid.repository.js', () => ({ maxBidResolver: async () => () => null }));
const controlledAdGroups = vi.fn();
const markControlled = vi.fn();
vi.mock('../../repositories/sd-bid-control.repository.js', () => ({
  sdBidControlRepository: {
    controlledAdGroups: (...a: unknown[]) => controlledAdGroups(...a),
    markControlled: (...a: unknown[]) => markControlled(...a),
  },
}));

const { advertisingService } = await import('../../services/advertising.service.js');
const { changeEventService } = await import('../../services/change-event.service.js');
const { advertisingController } = await import('../../controllers/advertising.controller.js');

const UK = 'A1F83G8C2ARO7P';
const REFUSAL = 'Cannot update bid for this targeting clause when the ad group has an enabled optimization rule.';

beforeEach(() => {
  vi.spyOn(changeEventService, 'recordInBackground').mockImplementation(() => undefined);
  targets.mockResolvedValue(new Map([
    ['t1', { ad_group_id: '359830693847051', campaign_id: 'c1', bid: 0.28, ad_type: 'SD' }],
    ['t2', { ad_group_id: 'g2', campaign_id: 'c2', bid: 0.3, ad_type: 'SD' }],
  ]));
  controlledAdGroups.mockResolvedValue(new Map([['359830693847051', 0.15]]));
  markControlled.mockResolvedValue(undefined);
  bulkUpdateSdTargetBids.mockResolvedValue([{ code: 'SUCCESS', targetId: 't2' }]);
});

const edit = (ids: string[]) => advertisingService.updateKeywordBids('593', {
  marketplace_id: UK,
  updates: ids.map((id) => ({ keyword_id: id, bid: 0.2, campaign_type: 'SPONSORED_DISPLAY' })),
} as never) as unknown as Promise<{ affected_count: number; failed_count: number; actions: Array<{ status: string; error: string | null }> }>;

describe('updateKeywordBids with Amazon-set SD bids', () => {
  it('refuses a flagged SD target without calling Amazon, naming the goal CPC', async () => {
    const out = await edit(['t1']);
    expect(bulkUpdateSdTargetBids).not.toHaveBeenCalled();
    expect(out.failed_count).toBe(1);
    expect(out.actions[0]!.error).toBe('Amazon sets this bid (goal CPC £0.15). Change it in the Amazon console.');
  });

  it('sends only the unflagged targets', async () => {
    const out = await edit(['t1', 't2']);
    expect(bulkUpdateSdTargetBids).toHaveBeenCalledWith([{ targetId: 't2', bid: 0.2 }]);
    expect(out.affected_count).toBe(1);
    expect(out.failed_count).toBe(1);
  });

  it('omits the amount when the goal is not known', async () => {
    controlledAdGroups.mockResolvedValue(new Map([['359830693847051', null]]));
    const out = await edit(['t1']);
    expect(out.actions[0]!.error).toBe('Amazon sets this bid. Change it in the Amazon console.');
  });

  it("keeps Amazon's own refusal and flags the ad group from it", async () => {
    controlledAdGroups.mockResolvedValue(new Map());
    bulkUpdateSdTargetBids.mockResolvedValue([{ code: 'INVALID_ARGUMENT', targetId: 't1', description: REFUSAL }]);
    const out = await edit(['t1']);
    expect(out.actions[0]!.error).toBe(REFUSAL);
    expect(markControlled).toHaveBeenCalledWith('esf_db_test', UK, [{ adGroupId: '359830693847051', campaignId: 'c1' }]);
  });

  it('the controller answers 422 with the reason', async () => {
    const res = { status: vi.fn(), json: vi.fn() };
    res.status.mockReturnValue(res);
    await advertisingController.updateKeywordBids(
      { user: { id: '593' }, body: { marketplace_id: UK, updates: [{ keyword_id: 't1', bid: 0.2, campaign_type: 'SPONSORED_DISPLAY' }] } } as never,
      res as never,
    );
    expect(res.status).toHaveBeenCalledWith(422);
    expect(String(res.json.mock.calls[0]![0].message)).toContain('Amazon sets this bid (goal CPC £0.15)');
    expect(bulkUpdateSdTargetBids).not.toHaveBeenCalled();
  });
});
