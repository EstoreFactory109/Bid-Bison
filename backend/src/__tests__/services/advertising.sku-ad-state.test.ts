/**
 * Tests for SKU-level pause/enable — one ASIN across every ad group it is advertised in.
 *
 * WHY THIS LEVEL EXISTS AT ALL
 * Amazon has no SKU switch. A SKU being advertised is N independent product ads, one per
 * ad group, and on a real account N is not small: the tenant this was built against runs
 * 4,116 product ads over 263 SKUs — one ASIN sits in 52 ad groups. "Stop advertising this
 * product" is therefore 90 separate calls unless something resolves the set for you.
 *
 * WHY state_source CARRIES THE WHOLE DESIGN
 * The dangerous direction is enabling, not pausing. If a user has switched off six ads by
 * hand because they perform badly, and later re-enables the SKU, a naive implementation
 * turns those six back on — spending money again on exactly what the user decided to stop,
 * with nothing in the UI to show it happened. So each row records what last set it, and:
 *   - pausing skips ads already paused by hand, leaving their 'manual' marker intact
 *   - enabling touches only the ads this action paused
 * Most of what follows pins those two rules.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const bulkUpdateProductAdStates = vi.fn();

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn(async () => ({ id: '1', db_name: 'esf_db_test' })) },
}));

vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: class {
    constructor(_db: string, _marketplace: string, _profileId?: string) {}
    bulkUpdateProductAdStates = bulkUpdateProductAdStates;
    listSpProductAds = vi.fn(async () => []);
  },
}));

vi.mock('../../repositories/advertising.repository.js', () => ({
  advertisingRepository: {
    listProductAdsByAsin: vi.fn(),
    getProductAdStateSources: vi.fn(),
    updateProductAdState: vi.fn(async () => 1),
    insertProductAdStates: vi.fn(async () => undefined),
    listProductAds: vi.fn(async () => ({ rows: [], total: 0 })),
    getProductAdStates: vi.fn(async () => new Map()),
  },
}));

const { advertisingService } = await import('../../services/advertising.service.js');
const { advertisingRepository } = await import('../../repositories/advertising.repository.js');

const repo = advertisingRepository as unknown as {
  listProductAdsByAsin: ReturnType<typeof vi.fn>;
  getProductAdStateSources: ReturnType<typeof vi.fn>;
  updateProductAdState: ReturnType<typeof vi.fn>;
  insertProductAdStates: ReturnType<typeof vi.fn>;
};

/** N product ads for one ASIN, each in its own ad group — the shape of a real SKU. */
const adsForAsin = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    ad_id: `ad-${i + 1}`,
    asin: 'B01',
    sku: 'SKU-1',
    campaign_id: `c${i + 1}`,
    ad_group_id: `g${i + 1}`,
  }));

/** Local state rows keyed by ad id. */
const stateMap = (entries: Array<[string, string | null, string | null]>) =>
  new Map(entries.map(([id, state, source]) => [id, { state, source }]));

const allSucceed = (ids: string[]) => ids.map(id => ({ code: 'SUCCESS', adId: id }));

const call = (state: string, extra: Record<string, unknown> = {}) =>
  advertisingService.updateSkuAdStates('1', {
    marketplace_id: 'ATVPDKIKX0DER', asin: 'B01', state, ...extra,
  } as never);

/** The ad ids actually sent to Amazon on the last call. */
const sentIds = () =>
  (bulkUpdateProductAdStates.mock.calls[0]?.[0] ?? []).map((u: { adId: string }) => u.adId);

/** The ad ids written locally. */
const writtenIds = () =>
  repo.updateProductAdState.mock.calls.map(c => (c[1] as { product_ad_id: string }).product_ad_id);

beforeEach(() => {
  vi.clearAllMocks();
  repo.updateProductAdState.mockResolvedValue(1);
  repo.insertProductAdStates.mockResolvedValue(undefined);
  repo.getProductAdStateSources.mockResolvedValue(new Map());
});

describe('updateSkuAdStates — pausing a whole SKU', () => {
  it('sends every ad for the ASIN in one bulk call', async () => {
    repo.listProductAdsByAsin.mockResolvedValue(adsForAsin(3));
    bulkUpdateProductAdStates.mockResolvedValue(allSucceed(['ad-1', 'ad-2', 'ad-3']));

    const result = await call('PAUSED');

    expect(bulkUpdateProductAdStates).toHaveBeenCalledTimes(1);
    expect(sentIds()).toEqual(['ad-1', 'ad-2', 'ad-3']);
    expect(result).toMatchObject({ asin: 'B01', state: 'PAUSED', requested: 3, applied: 3, failed: 0 });
  });

  it('stamps the rows it pauses as sku_bulk, so enabling can find them again', async () => {
    repo.listProductAdsByAsin.mockResolvedValue(adsForAsin(2));
    bulkUpdateProductAdStates.mockResolvedValue(allSucceed(['ad-1', 'ad-2']));

    await call('PAUSED');

    for (const c of repo.updateProductAdState.mock.calls) {
      expect(c[1]).toMatchObject({ state: 'PAUSED', state_source: 'sku_bulk' });
    }
  });

  // The rule that makes the action reversible: a hand-paused ad keeps its 'manual'
  // marker, so the later enable leaves it off.
  it('leaves an ad the user already paused by hand completely alone', async () => {
    repo.listProductAdsByAsin.mockResolvedValue(adsForAsin(3));
    repo.getProductAdStateSources.mockResolvedValue(
      stateMap([['ad-2', 'PAUSED', 'manual']]),
    );
    bulkUpdateProductAdStates.mockResolvedValue(allSucceed(['ad-1', 'ad-3']));

    const result = await call('PAUSED');

    expect(sentIds()).toEqual(['ad-1', 'ad-3']);
    expect(writtenIds()).not.toContain('ad-2');
    expect(result).toMatchObject({ requested: 3, applied: 2, skipped: 1 });
  });

  // An ad this action paused before is re-sent: its marker is already sku_bulk, and
  // re-pausing it is harmless and keeps Amazon and our copy in step.
  it('still includes an ad the SKU action itself paused earlier', async () => {
    repo.listProductAdsByAsin.mockResolvedValue(adsForAsin(2));
    repo.getProductAdStateSources.mockResolvedValue(
      stateMap([['ad-1', 'PAUSED', 'sku_bulk']]),
    );
    bulkUpdateProductAdStates.mockResolvedValue(allSucceed(['ad-1', 'ad-2']));

    await call('PAUSED');

    expect(sentIds()).toEqual(['ad-1', 'ad-2']);
  });
});

describe('updateSkuAdStates — enabling a whole SKU', () => {
  it('re-enables only the ads this action paused', async () => {
    repo.listProductAdsByAsin.mockResolvedValue(adsForAsin(4));
    repo.getProductAdStateSources.mockResolvedValue(
      stateMap([
        ['ad-1', 'PAUSED', 'sku_bulk'],  // this action's doing → comes back
        ['ad-2', 'PAUSED', 'manual'],    // a deliberate per-ad decision → stays off
        ['ad-3', 'ENABLED', null],       // untouched by us → nothing to do
        ['ad-4', 'PAUSED', 'sku_bulk'],  // → comes back
      ]),
    );
    bulkUpdateProductAdStates.mockResolvedValue(allSucceed(['ad-1', 'ad-4']));

    const result = await call('ENABLED');

    expect(sentIds()).toEqual(['ad-1', 'ad-4']);
    expect(result).toMatchObject({ requested: 4, applied: 2, skipped: 2 });
  });

  // The money question, stated on its own.
  it('never turns an individually paused ad back on', async () => {
    repo.listProductAdsByAsin.mockResolvedValue(adsForAsin(2));
    repo.getProductAdStateSources.mockResolvedValue(
      stateMap([
        ['ad-1', 'PAUSED', 'manual'],
        ['ad-2', 'PAUSED', 'manual'],
      ]),
    );

    const result = await call('ENABLED');

    expect(bulkUpdateProductAdStates).not.toHaveBeenCalled();
    expect(repo.updateProductAdState).not.toHaveBeenCalled();
    expect(result).toMatchObject({ applied: 0, skipped: 2 });
  });

  it('does nothing when the SKU was never paused through this action', async () => {
    repo.listProductAdsByAsin.mockResolvedValue(adsForAsin(3));
    repo.getProductAdStateSources.mockResolvedValue(new Map());

    const result = await call('ENABLED');

    expect(bulkUpdateProductAdStates).not.toHaveBeenCalled();
    expect(result).toMatchObject({ requested: 3, applied: 0, skipped: 3 });
  });
});

describe('updateSkuAdStates — Amazon first, database second', () => {
  it('writes only the ads Amazon confirmed inside a partial 207', async () => {
    repo.listProductAdsByAsin.mockResolvedValue(adsForAsin(3));
    bulkUpdateProductAdStates.mockResolvedValue([
      { code: 'SUCCESS', adId: 'ad-1' },
      { code: 'INVALID_ARGUMENT', adId: 'ad-2', details: 'archived' },
      { code: 'SUCCESS', adId: 'ad-3' },
    ]);

    const result = await call('PAUSED');

    expect(writtenIds()).toEqual(['ad-1', 'ad-3']);
    expect(result).toMatchObject({ applied: 2, failed: 1 });
  });

  it('writes nothing when Amazon rejects the whole batch', async () => {
    repo.listProductAdsByAsin.mockResolvedValue(adsForAsin(2));
    bulkUpdateProductAdStates.mockResolvedValue([
      { code: 'ERROR', campaignId: 'ad-1', details: 'connect ETIMEDOUT' },
      { code: 'ERROR', campaignId: 'ad-2', details: 'connect ETIMEDOUT' },
    ]);

    const result = await call('PAUSED');

    expect(repo.updateProductAdState).not.toHaveBeenCalled();
    expect(result).toMatchObject({ applied: 0, failed: 2 });
  });

  it('inserts a row for a confirmed ad that has none yet', async () => {
    repo.listProductAdsByAsin.mockResolvedValue(adsForAsin(1));
    repo.updateProductAdState.mockResolvedValue(0);
    bulkUpdateProductAdStates.mockResolvedValue(allSucceed(['ad-1']));

    await call('PAUSED');

    expect(repo.insertProductAdStates).toHaveBeenCalledWith(
      'esf_db_test',
      [expect.objectContaining({ product_ad_id: 'ad-1', state: 'PAUSED', state_source: 'sku_bulk' })],
    );
  });
});

describe('updateSkuAdStates — refuses bad input before calling Amazon', () => {
  beforeEach(() => repo.listProductAdsByAsin.mockResolvedValue(adsForAsin(2)));

  it.each(['ARCHIVED', '', 'OFF'])('refuses state %s', async (state) => {
    await expect(call(state)).rejects.toThrow("state must be 'ENABLED' or 'PAUSED'");
    expect(bulkUpdateProductAdStates).not.toHaveBeenCalled();
  });

  it('refuses a missing asin', async () => {
    await expect(
      advertisingService.updateSkuAdStates('1', {
        marketplace_id: 'ATVPDKIKX0DER', asin: '  ', state: 'PAUSED',
      } as never),
    ).rejects.toThrow('asin is required');
  });

  it('reports an ASIN that has no product ads rather than silently succeeding', async () => {
    repo.listProductAdsByAsin.mockResolvedValue([]);
    await expect(call('PAUSED')).rejects.toThrow('No product ads found');
  });

  it('upper-cases the asin so a lowercase paste still resolves', async () => {
    bulkUpdateProductAdStates.mockResolvedValue(allSucceed(['ad-1', 'ad-2']));
    await advertisingService.updateSkuAdStates('1', {
      marketplace_id: 'ATVPDKIKX0DER', asin: 'b01', state: 'paused',
    } as never);
    expect(repo.listProductAdsByAsin).toHaveBeenCalledWith('esf_db_test', 'ATVPDKIKX0DER', 'B01');
  });
});

describe('getSkuAdScope — what the confirmation is built from', () => {
  it('counts the ads, ad groups and campaigns the action would reach', async () => {
    repo.listProductAdsByAsin.mockResolvedValue([
      { ad_id: 'ad-1', asin: 'B01', sku: 'S', campaign_id: 'c1', ad_group_id: 'g1' },
      { ad_id: 'ad-2', asin: 'B01', sku: 'S', campaign_id: 'c1', ad_group_id: 'g2' },
      { ad_id: 'ad-3', asin: 'B01', sku: 'S', campaign_id: 'c2', ad_group_id: 'g3' },
    ]);
    repo.getProductAdStateSources.mockResolvedValue(
      stateMap([['ad-1', 'ENABLED', null], ['ad-2', 'PAUSED', 'manual']]),
    );

    const scope = await advertisingService.getSkuAdScope('1', 'ATVPDKIKX0DER', 'B01');

    expect(scope).toMatchObject({
      asin: 'B01', total_ads: 3, ad_groups: 3, campaigns: 2,
      enabled: 1, paused: 1, unknown: 1, paused_individually: 1,
    });
  });

  it('survives the local state read failing', async () => {
    repo.listProductAdsByAsin.mockResolvedValue(adsForAsin(2));
    repo.getProductAdStateSources.mockRejectedValue(new Error('pool exhausted'));

    const scope = await advertisingService.getSkuAdScope('1', 'ATVPDKIKX0DER', 'B01');

    expect(scope).toMatchObject({ total_ads: 2, unknown: 2 });
  });
});
