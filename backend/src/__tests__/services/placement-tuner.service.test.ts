import { beforeEach, describe, expect, it, vi } from 'vitest';

const repo = vi.hoisted(() => ({
  getSettings: vi.fn(),
  listOwnMasterIds: vi.fn(),
  raisesStopped: vi.fn(async () => false),
  campaignMeta: vi.fn(async () => new Map()),
}));

vi.mock('../../repositories/autopilot.repository.js', () => ({
  autopilotRepository: { getSettings: repo.getSettings, listOwnMasterIds: repo.listOwnMasterIds, raisesStopped: repo.raisesStopped },
}));
vi.mock('../../repositories/placement.repository.js', async (orig) => ({
  ...(await orig<typeof import('../../repositories/placement.repository.js')>()),
  placementRepository: {
    campaignMeta: repo.campaignMeta,
    placementsOf: async () => new Map(),
    statsByPlacement: async () => new Map(),
    lastTopChanges: async () => new Map(),
  },
}));
vi.mock('../../repositories/max-bid.repository.js', () => ({ maxBidRepository: { getLimits: async () => null } }));
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({}) }));

const { placementTunerService } = await import('../../services/placement-tuner.service.js');

const job = { userId: 1, dbName: 'esf_db_test', marketplaceId: 'A1F83G8C2ARO7P', live: true };
const check = { watchUntil: null, notePlacementChange: vi.fn() } as never;
const strategy = (id: number, campaigns: string[]) => ({
  id, rule_mode: 'AI_STRATEGY', rule_type: 'bid', description: '{}',
  campaign_list: JSON.stringify(Object.fromEntries(campaigns.map((c) => [c, c]))),
});
const masters = [strategy(1, ['111']), strategy(2, ['222'])];

describe('placementTunerService permission', () => {
  beforeEach(() => vi.clearAllMocks());

  it('changes nothing when placement changes are switched off', async () => {
    repo.getSettings.mockResolvedValue({ allow_placement_changes: false });
    await placementTunerService.run(job, check, masters);
    expect(repo.campaignMeta).not.toHaveBeenCalled();
  });

  it('changes nothing without Autopilot settings, or when they cannot be read', async () => {
    repo.getSettings.mockResolvedValue(null);
    await placementTunerService.run(job, check, masters);
    repo.getSettings.mockRejectedValue(new Error('no table'));
    await placementTunerService.run(job, check, masters);
    expect(repo.campaignMeta).not.toHaveBeenCalled();
  });

  it('tunes only the campaigns of Autopilot strategies when switched on', async () => {
    repo.getSettings.mockResolvedValue({ allow_placement_changes: true });
    repo.listOwnMasterIds.mockResolvedValue(new Set([2]));
    await placementTunerService.run(job, check, masters);
    expect(repo.campaignMeta).toHaveBeenCalledWith(job.dbName, job.marketplaceId, ['222']);
  });
});
