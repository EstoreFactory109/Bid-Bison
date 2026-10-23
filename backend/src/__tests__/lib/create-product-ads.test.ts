import { describe, expect, it, vi } from 'vitest';
import { AmazonAdvertisingClient } from '../../lib/amazon-advertising.client.js';

describe('createProductAds sends products in batches', () => {
  it('250 products go as 3 requests of at most 100, results in order', async () => {
    const client = new AmazonAdvertisingClient('esf_db_test', 'ATVPDKIKX0DER', 'p1');
    const sizes: number[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (client as any).post = vi.fn(async (_path: string, body: { productAds: Array<{ asin: string }> }) => {
      sizes.push(body.productAds.length);
      return { productAds: { success: body.productAds.map((a, i) => ({ adId: `ad-${a.asin}`, index: i })), error: [] } };
    });
    const ads = Array.from({ length: 250 }, (_, i) => ({ campaign_id: 'c', ad_group_id: 'g', asin: `A${i}`, sku: `S${i}` }));
    const res = await client.createProductAds(ads);
    expect(sizes).toEqual([100, 100, 50]);
    expect(res).toHaveLength(250);
    expect(res[0]!.adId).toBe('ad-A0');
    expect(res[249]!.adId).toBe('ad-A249');
  });
});
