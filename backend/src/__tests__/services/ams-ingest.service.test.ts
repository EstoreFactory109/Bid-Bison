/**
 * Routing is the risky part of ingest: queues are shared by every tenant and a record names its
 * owner only by Amazon's advertiser_id, which nothing else stores. A routing bug either drops a
 * tenant's data or — far worse — writes one seller's numbers into another seller's database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const tenantQueries = new Map<string, ReturnType<typeof vi.fn>>();
function tenantQuery(db: string) {
  let q = tenantQueries.get(db);
  if (!q) { q = vi.fn().mockResolvedValue([[], null]); tenantQueries.set(db, q); }
  return q;
}

vi.mock('../../lib/tenant-db.js', () => ({
  getTenantPool: vi.fn((db: string) => ({ query: tenantQuery(db) })),
}));
vi.mock('../../services/user-db-migration.service.js', () => ({
  amsSchemaBackfillService: { ensureForTenant: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('../../services/data-fetch-gate.service.js', () => ({
  dataFetchGate: { isReportFetchAllowed: vi.fn() },
}));
vi.mock('../../repositories/ams-subscription.repository.js', () => ({
  amsSubscriptionRepository: {
    findRoutable: vi.fn(),
    setAdvertiserId: vi.fn().mockResolvedValue(undefined),
    touchLastMessage: vi.fn().mockResolvedValue(undefined),
  },
}));

const { processAmsBatch } = await import('../../services/ams-ingest.service.js');
const { amsSubscriptionRepository } = await import('../../repositories/ams-subscription.repository.js');
const repo = amsSubscriptionRepository as unknown as Record<string, ReturnType<typeof vi.fn>>;

const sub = (over: Record<string, unknown>) => ({
  id: 1, user_id: 1, db_name: 'esf_db_a', marketplace_id: 'MKT', profile_id: 'P1', advertiser_id: null,
  region: 'na', dataset_id: 'sp-traffic', subscription_id: 's', destination_arn: 'arn', status: 'ACTIVE',
  last_message_at: null, last_error: null, created_at: 0, updated_at: 0, ...over,
});

let advCounter = 0;
const rec = (over: Record<string, unknown> = {}) => ({
  idempotency_id: `i-${Math.random()}`, dataset_id: 'sp-traffic', marketplace_id: 'MKT',
  campaign_id: 'C1', time_window_start: '2026-10-05T14:00:00Z', clicks: 1, cost: 0.5, ...over,
});

const inserts = (db: string) =>
  tenantQuery(db).mock.calls.filter((c) => String(c[0]).includes('INSERT INTO'));

beforeEach(async () => {
  vi.clearAllMocks();
  tenantQueries.clear();
  const { dataFetchGate } = await import('../../services/data-fetch-gate.service.js');
  (dataFetchGate.isReportFetchAllowed as ReturnType<typeof vi.fn>).mockResolvedValue(true);
  repo.setAdvertiserId.mockResolvedValue(undefined);
  repo.touchLastMessage.mockResolvedValue(undefined);
  const { amsSchemaBackfillService } = await import('../../services/user-db-migration.service.js');
  (amsSchemaBackfillService.ensureForTenant as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  const { getTenantPool } = await import('../../lib/tenant-db.js');
  (getTenantPool as ReturnType<typeof vi.fn>).mockImplementation((db: string) => ({ query: tenantQuery(db) }));
  advCounter += 1;  // fresh advertiser id per test, the route cache is module-level
});

describe('processAmsBatch routing', () => {
  it('routes by a known advertiser_id without probing tenant DBs', async () => {
    const adv = `known-${advCounter}`;
    repo.findRoutable.mockResolvedValue([sub({ advertiser_id: adv })]);

    const r = await processAmsBatch({ queueDataset: 'sp-traffic', records: [rec({ advertiser_id: adv })] });

    expect(r).toEqual({ written: 1, dropped: 0 });
    expect(inserts('esf_db_a')).toHaveLength(1);
    expect(String(inserts('esf_db_a')[0]![0])).toMatch(/INSERT INTO ams_sp_traffic_hourly[\s\S]*ON DUPLICATE KEY UPDATE/);
    expect(repo.setAdvertiserId).not.toHaveBeenCalled();
  });

  it('learns an unknown advertiser from the tenant that owns the campaign, and only that tenant', async () => {
    const adv = `learn-${advCounter}`;
    repo.findRoutable.mockResolvedValue([
      sub({ user_id: 1, db_name: 'esf_db_a', profile_id: 'PA' }),
      sub({ user_id: 2, db_name: 'esf_db_b', profile_id: 'PB' }),
    ]);
    tenantQuery('esf_db_a').mockResolvedValue([[], null]);              // A does not own C1
    tenantQuery('esf_db_b').mockImplementation((sql: string) =>
      Promise.resolve(String(sql).includes('all_campaign_list') ? [[{ 1: 1 }], null] : [[], null]));

    const r = await processAmsBatch({ queueDataset: 'sp-traffic', records: [rec({ advertiser_id: adv })] });

    expect(r.written).toBe(1);
    expect(repo.setAdvertiserId).toHaveBeenCalledWith(2, 'PB', adv);
    expect(inserts('esf_db_a')).toHaveLength(0);
    expect(inserts('esf_db_b')).toHaveLength(1);
  });

  it('fans one advertiser out to every tenant that subscribed it', async () => {
    const adv = `shared-${advCounter}`;
    repo.findRoutable.mockResolvedValue([
      sub({ user_id: 1, db_name: 'esf_db_agency', profile_id: 'P', advertiser_id: adv }),
      sub({ user_id: 2, db_name: 'esf_db_seller', profile_id: 'P', advertiser_id: adv }),
    ]);

    const r = await processAmsBatch({ queueDataset: 'sp-traffic', records: [rec({ advertiser_id: adv })] });

    expect(r.written).toBe(2);
    expect(inserts('esf_db_agency')).toHaveLength(1);
    expect(inserts('esf_db_seller')).toHaveLength(1);
  });

  it('drops records no tenant owns, and records with no routing keys', async () => {
    repo.findRoutable.mockResolvedValue([sub({ advertiser_id: 'someone-else' })]);

    const r = await processAmsBatch({
      queueDataset: 'sp-traffic',
      records: [rec({ advertiser_id: `orphan-${advCounter}` }), rec({ advertiser_id: undefined })],
    });

    expect(r).toEqual({ written: 0, dropped: 2 });
    expect(inserts('esf_db_a')).toHaveLength(0);
  });

  it('writes nothing for a seller whose background data fetching is cut off', async () => {
    const adv = `gated-${advCounter}`;
    repo.findRoutable.mockResolvedValue([sub({ user_id: 900 + advCounter, advertiser_id: adv })]);
    const { dataFetchGate } = await import('../../services/data-fetch-gate.service.js');
    (dataFetchGate.isReportFetchAllowed as ReturnType<typeof vi.fn>).mockResolvedValue(false);

    const r = await processAmsBatch({ queueDataset: 'sp-traffic', records: [rec({ advertiser_id: adv })] });

    expect(r.written).toBe(0);
    expect(inserts('esf_db_a')).toHaveLength(0);
  });

  it('writes each dataset to its own table', async () => {
    const adv = `ds-${advCounter}`;
    repo.findRoutable.mockResolvedValue([sub({ advertiser_id: adv })]);

    await processAmsBatch({
      queueDataset: 'sp-traffic',
      records: [
        rec({ advertiser_id: adv }),
        rec({ advertiser_id: adv, dataset_id: 'sp-conversion', attributed_sales_7d: 10 }),
        { advertiser_id: adv, marketplace_id: 'MKT', dataset_id: 'budget-usage', budget_scope_type: 'CAMPAIGN',
          budget_scope_id: 'C1', budget: 50, budget_usage_percentage: 40, usage_updated_timestamp: '2026-10-05T14:00:00Z' },
      ],
    });

    const sql = inserts('esf_db_a').map((c) => String(c[0]));
    expect(sql.some((s) => s.includes('ams_sp_traffic_hourly'))).toBe(true);
    expect(sql.some((s) => s.includes('ams_sp_conversion_hourly'))).toBe(true);
    // Budget readings arrive out of order — only a newer one may overwrite.
    expect(sql.find((s) => s.includes('ams_budget_usage'))).toMatch(/IF\(VALUES\(usage_updated_at\) >= usage_updated_at/);
  });
});
