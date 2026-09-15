/**
 * Tests for per-product pause/enable — the narrowest lever Amazon offers.
 *
 * WHY THE ORDER IS THE WHOLE FEATURE
 * A product recorded as PAUSED locally while it is still ENABLED on Amazon is worse
 * than an outright error: the user sees "Paused", stops watching it, and keeps paying
 * for the clicks. So Amazon is asked first and `product_ads_state` is written ONLY on a
 * confirmed success. Amazon answers with a 207 carrying per-item codes, so the HTTP
 * status cannot be the answer — the item's own code has to be read. Most of what
 * follows pins that one property.
 *
 * WHY THE READ PATH IS HYDRATED AT ALL
 * The advertised-product report has no per-ad state, and advertising_product_ads is
 * empty on every tenant (only the legacy PHP app ever wrote to it). So the list fills
 * the column from Amazon the first time it sees an ad, caches it, and revalidates in
 * the background once stale. That work sits inside the product list, which means its
 * failure mode is the thing to pin down: an Amazon outage must cost the user the state
 * column and nothing else. Never the page.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const bulkUpdateProductAdStates = vi.fn();
const listSpProductAds = vi.fn();

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn(async () => ({ id: '1', db_name: 'esf_db_test' })) },
}));

vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: class {
    constructor(_db: string, _marketplace: string, _profileId?: string) {}
    bulkUpdateProductAdStates = bulkUpdateProductAdStates;
    listSpProductAds = listSpProductAds;
  },
}));

vi.mock('../../repositories/advertising.repository.js', () => ({
  advertisingRepository: {
    listProductAds: vi.fn(),
    getProductAdStates: vi.fn(),
    insertProductAdStates: vi.fn(async () => undefined),
    updateProductAdState: vi.fn(async () => 1),
  },
}));

const { advertisingService } = await import('../../services/advertising.service.js');
const { advertisingRepository } = await import('../../repositories/advertising.repository.js');

const repo = advertisingRepository as unknown as {
  listProductAds: ReturnType<typeof vi.fn>;
  getProductAdStates: ReturnType<typeof vi.fn>;
  insertProductAdStates: ReturnType<typeof vi.fn>;
  updateProductAdState: ReturnType<typeof vi.fn>;
};

/** One row as listProductAds returns it — only the fields this path reads. */
const adRow = (over: Record<string, unknown> = {}) => ({
  ad_id: 'ad-1', asin: 'B01', sku: 'SKU-1',
  campaign_id: 'c1', campaign_name: 'SP – Q4', ad_group_id: 'g1', ad_group_name: 'Exact',
  clicks: 10, spend: 5,
  ...over,
});

const toggle = (state: string, extra: Record<string, unknown> = {}) =>
  advertisingService.updateProductAdState('1', 'ad-1', {
    marketplace_id: 'ATVPDKIKX0DER', state, ...extra,
  } as never);

const listAds = () =>
  advertisingService.getProductAds('1', {
    marketplace_id: 'ATVPDKIKX0DER', page: 1, 'per-page': 20,
  } as never) as unknown as Promise<{ records: Array<Record<string, unknown>> }>;

const NOW = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
  vi.clearAllMocks();
  repo.updateProductAdState.mockResolvedValue(1);
  repo.insertProductAdStates.mockResolvedValue(undefined);
  repo.getProductAdStates.mockResolvedValue(new Map());
  repo.listProductAds.mockResolvedValue({ rows: [], total: 0 });
  listSpProductAds.mockResolvedValue([]);
});

describe('updateProductAdState — Amazon first, database second', () => {
  it('writes the new state locally once Amazon confirms it', async () => {
    bulkUpdateProductAdStates.mockResolvedValue([{ code: 'SUCCESS', adId: 'ad-1' }]);

    const result = await toggle('PAUSED', { campaign_id: 'c1', asin: 'B01' });

    expect(bulkUpdateProductAdStates).toHaveBeenCalledWith([{ adId: 'ad-1', state: 'PAUSED' }]);
    expect(repo.updateProductAdState).toHaveBeenCalledWith(
      'esf_db_test',
      expect.objectContaining({ product_ad_id: 'ad-1', state: 'PAUSED', marketplace_id: 'ATVPDKIKX0DER' }),
    );
    expect(result).toEqual({ product_ad_id: 'ad-1', state: 'PAUSED' });
  });

  // The reason the per-item code is read at all. Amazon returns 207 for this, so a
  // caller that trusted the HTTP status would record a pause that never happened.
  it('writes nothing locally when Amazon rejects the item inside a 207', async () => {
    bulkUpdateProductAdStates.mockResolvedValue([
      { code: 'INVALID_ARGUMENT', adId: 'ad-1', details: 'ad is archived' },
    ]);

    await expect(toggle('PAUSED')).rejects.toThrow('ad is archived');
    expect(repo.updateProductAdState).not.toHaveBeenCalled();
    expect(repo.insertProductAdStates).not.toHaveBeenCalled();
  });

  // runChunkedUpdate swallows a whole-batch throw and reports it as a synthetic ERROR
  // row keyed by campaignId, not adId — so the lookup has to find it either way.
  it('surfaces a batch-level failure that carries the id under campaignId', async () => {
    bulkUpdateProductAdStates.mockResolvedValue([
      { code: 'ERROR', campaignId: 'ad-1', details: 'connect ETIMEDOUT' },
    ]);

    await expect(toggle('ENABLED')).rejects.toThrow('connect ETIMEDOUT');
    expect(repo.updateProductAdState).not.toHaveBeenCalled();
  });

  it('writes nothing locally when Amazon answers with no rows at all', async () => {
    bulkUpdateProductAdStates.mockResolvedValue([]);

    await expect(toggle('PAUSED')).rejects.toThrow();
    expect(repo.updateProductAdState).not.toHaveBeenCalled();
  });

  it('inserts a row when the ad has no local row yet', async () => {
    bulkUpdateProductAdStates.mockResolvedValue([{ code: 'SUCCESS', adId: 'ad-1' }]);
    repo.updateProductAdState.mockResolvedValue(0);

    await toggle('PAUSED');

    expect(repo.insertProductAdStates).toHaveBeenCalledWith(
      'esf_db_test',
      [expect.objectContaining({ product_ad_id: 'ad-1', state: 'PAUSED' })],
    );
  });

  // Amazon has already changed; failing the request would have the user retry something
  // that already happened. The local copy heals on the next list load.
  it('still succeeds when the local write throws', async () => {
    bulkUpdateProductAdStates.mockResolvedValue([{ code: 'SUCCESS', adId: 'ad-1' }]);
    repo.updateProductAdState.mockRejectedValue(new Error('table is gone'));

    await expect(toggle('PAUSED')).resolves.toEqual({ product_ad_id: 'ad-1', state: 'PAUSED' });
  });

  describe('rejects before calling Amazon', () => {
    it.each([
      ['ARCHIVED', 'archiving cannot be undone, so it is not offered as a toggle'],
      ['', 'empty'],
      ['DELETED', 'not a state this control produces'],
    ])('refuses state %s', async (state) => {
      await expect(toggle(state)).rejects.toThrow("state must be 'ENABLED' or 'PAUSED'");
      expect(bulkUpdateProductAdStates).not.toHaveBeenCalled();
    });

    it('refuses a blank ad id', async () => {
      await expect(
        advertisingService.updateProductAdState('1', '   ', {
          marketplace_id: 'ATVPDKIKX0DER', state: 'PAUSED',
        } as never),
      ).rejects.toThrow('product ad id is required');
      expect(bulkUpdateProductAdStates).not.toHaveBeenCalled();
    });
  });

  it('accepts a lowercase state and sends Amazon the canonical form', async () => {
    bulkUpdateProductAdStates.mockResolvedValue([{ code: 'SUCCESS', adId: 'ad-1' }]);

    await toggle('paused');

    expect(bulkUpdateProductAdStates).toHaveBeenCalledWith([{ adId: 'ad-1', state: 'PAUSED' }]);
  });
});

describe('getProductAds — state hydration', () => {
  it('fetches unseen ads from Amazon, caches them, and puts the state on the row', async () => {
    repo.listProductAds.mockResolvedValue({ rows: [adRow()], total: 1 });
    listSpProductAds.mockResolvedValue([{ adId: 'ad-1', state: 'PAUSED' }]);

    const { records } = await listAds();

    expect(listSpProductAds).toHaveBeenCalledWith({ adIds: ['ad-1'] });
    expect(repo.insertProductAdStates).toHaveBeenCalledWith(
      'esf_db_test',
      [expect.objectContaining({
        product_ad_id: 'ad-1', state: 'PAUSED',
        campaign_id: 'c1', ad_group_id: 'g1', asin: 'B01', sku: 'SKU-1',
      })],
    );
    expect(records[0]!['product_ads_state']).toBe('PAUSED');
  });

  it('uses a fresh cached state without calling Amazon', async () => {
    repo.listProductAds.mockResolvedValue({ rows: [adRow()], total: 1 });
    repo.getProductAdStates.mockResolvedValue(
      new Map([['ad-1', { state: 'ENABLED', updated_at: NOW() }]]),
    );

    const { records } = await listAds();

    expect(listSpProductAds).not.toHaveBeenCalled();
    expect(records[0]!['product_ads_state']).toBe('ENABLED');
  });

  // A twelve-hour-old state is still worth far more than a spinner, so the stale row
  // renders from cache and the refresh happens after the response is built.
  it('renders a stale state from cache and revalidates in the background', async () => {
    repo.listProductAds.mockResolvedValue({ rows: [adRow()], total: 1 });
    repo.getProductAdStates.mockResolvedValue(
      new Map([['ad-1', { state: 'ENABLED', updated_at: NOW() - 13 * 60 * 60 }]]),
    );
    listSpProductAds.mockResolvedValue([{ adId: 'ad-1', state: 'PAUSED' }]);

    const { records } = await listAds();

    expect(records[0]!['product_ads_state']).toBe('ENABLED');

    await new Promise((resolve) => setImmediate(resolve));
    expect(listSpProductAds).toHaveBeenCalledWith({ adIds: ['ad-1'] });
    // Background refresh updates the existing row rather than inserting a second one.
    expect(repo.updateProductAdState).toHaveBeenCalled();
    expect(repo.insertProductAdStates).not.toHaveBeenCalled();
  });

  // The whole point of the try/catch around hydration.
  it('still returns the rows when Amazon is down', async () => {
    repo.listProductAds.mockResolvedValue({ rows: [adRow()], total: 1 });
    listSpProductAds.mockRejectedValue(new Error('503 Service Unavailable'));

    const { records } = await listAds();

    expect(records).toHaveLength(1);
    expect(records[0]!['product_ads_state']).toBeNull();
    expect(records[0]!['clicks']).toBe(10);
  });

  it('still returns the rows when the local state read fails', async () => {
    repo.listProductAds.mockResolvedValue({ rows: [adRow()], total: 1 });
    repo.getProductAdStates.mockRejectedValue(new Error('tenant pool exhausted'));
    listSpProductAds.mockResolvedValue([{ adId: 'ad-1', state: 'ENABLED' }]);

    const { records } = await listAds();

    expect(records).toHaveLength(1);
    expect(records[0]!['product_ads_state']).toBe('ENABLED');
  });

  // Guessing ENABLED here would invite the user to "pause" something already paused.
  it('records a null state for an ad Amazon does not return', async () => {
    repo.listProductAds.mockResolvedValue({ rows: [adRow()], total: 1 });
    listSpProductAds.mockResolvedValue([]);

    const { records } = await listAds();

    expect(records[0]!['product_ads_state']).toBeNull();
    // Cached all the same, so the next page load stops asking Amazon about it.
    expect(repo.insertProductAdStates).toHaveBeenCalledWith(
      'esf_db_test',
      [expect.objectContaining({ product_ad_id: 'ad-1', state: null })],
    );
  });

  it('asks Amazon once for the whole page, not once per row', async () => {
    repo.listProductAds.mockResolvedValue({
      rows: [adRow(), adRow({ ad_id: 'ad-2', asin: 'B02' }), adRow({ ad_id: 'ad-3', asin: 'B03' })],
      total: 3,
    });
    listSpProductAds.mockResolvedValue([
      { adId: 'ad-1', state: 'ENABLED' },
      { adId: 'ad-2', state: 'PAUSED' },
      { adId: 'ad-3', state: 'ENABLED' },
    ]);

    const { records } = await listAds();

    expect(listSpProductAds).toHaveBeenCalledTimes(1);
    expect(listSpProductAds).toHaveBeenCalledWith({ adIds: ['ad-1', 'ad-2', 'ad-3'] });
    expect(records.map(r => r['product_ads_state'])).toEqual(['ENABLED', 'PAUSED', 'ENABLED']);
  });

  it('skips Amazon entirely for rows with no ad id', async () => {
    repo.listProductAds.mockResolvedValue({
      rows: [adRow({ ad_id: null, campaign_name: null })],
      total: 1,
    });

    const { records } = await listAds();

    expect(listSpProductAds).not.toHaveBeenCalled();
    expect(records[0]!['product_ads_state']).toBeNull();
  });

  it('leaves an empty page untouched', async () => {
    repo.listProductAds.mockResolvedValue({ rows: [], total: 0 });

    const { records } = await listAds();

    expect(records).toEqual([]);
    expect(repo.getProductAdStates).not.toHaveBeenCalled();
    expect(listSpProductAds).not.toHaveBeenCalled();
  });
});
