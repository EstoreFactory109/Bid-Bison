/** The Buy Box alert's candidates and its keep-the-old-list rules (services/buy-box.service.ts). */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const query = vi.fn();
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query }) }));
vi.mock('../../lib/sp-api.client.js', () => ({ openSpApiSession: vi.fn(), spApiCall: vi.fn() }));

const { openSpApiSession, spApiCall } = await import('../../lib/sp-api.client.js');
const { buyBoxService } = await import('../../services/buy-box.service.js');

const session = { accessToken: 't', host: 'h', sellerId: 'ME' };
const row = (asin: string) => ({ asin, parent_asin: null, sku: `${asin}-sku`, item_name: asin, image_url: null, spend: 5 });
const answer = (asin: string, sellerId: string) => ({
  status: 200, rateLimit: 1000, retryAfter: null,
  data: { responses: [{ status: { statusCode: 200 }, body: { asin, featuredBuyingOptions: [{ buyingOptionType: 'New', segmentedFeaturedOffers: [{ sellerId, listingPrice: { amount: 9 }, featuredOfferSegments: [{ segmentDetails: { glanceViewWeightPercentage: 100 } }] }] }] } }] },
});

describe('buyBoxService.alertRows', () => {
  beforeEach(() => { query.mockReset(); vi.mocked(openSpApiSession).mockReset(); vi.mocked(spApiCall).mockReset(); });

  it('reads the candidates from the LATEST listings snapshot, Active only (an ASIN Active in an older report and Inactive now has no offer)', async () => {
    vi.mocked(openSpApiSession).mockResolvedValue(session);
    query.mockResolvedValue([[]]);
    await buyBoxService.alertRows('db', 'ATVPDKIKX0DER');
    const [sql, params] = query.mock.calls[0]!;
    expect(String(sql)).toContain('system_event_process_id = (');
    expect(String(sql)).toMatch(/UPPER\(TRIM\(COALESCE\(p\.status, ''\)\)\) = 'ACTIVE'/);
    expect(params).toHaveLength(4);
  });

  it('returns only the listings under 100% with the winner, worst first', async () => {
    vi.mocked(openSpApiSession).mockResolvedValue(session);
    query.mockResolvedValue([[row('B0A'), row('B0B')]]);
    vi.mocked(spApiCall).mockResolvedValue({
      status: 200, rateLimit: 1000, retryAfter: null,
      data: { responses: [answer('B0A', 'ME').data.responses[0], answer('B0B', 'OTHER').data.responses[0]] },
    } as never);
    const rows = await buyBoxService.alertRows('db', 'ATVPDKIKX0DER');
    expect(rows).toHaveLength(1);
    expect(rows![0]).toMatchObject({ asin: 'B0B', buy_box_percentage: 0, winner_seller_id: 'OTHER', winner_price: 9, source: 'pricing_api' });
  });

  it('keeps the previous alerts (null) with no connection, no seller id, a refusal or nothing read', async () => {
    vi.mocked(openSpApiSession).mockResolvedValueOnce(null);
    expect(await buyBoxService.alertRows('db', 'M')).toBeNull();
    vi.mocked(openSpApiSession).mockResolvedValueOnce({ ...session, sellerId: null });
    expect(await buyBoxService.alertRows('db', 'M')).toBeNull();
    vi.mocked(openSpApiSession).mockResolvedValue(session);
    query.mockResolvedValue([[row('B0A')]]);
    vi.mocked(spApiCall).mockResolvedValueOnce({ status: 403, data: null, rateLimit: null, retryAfter: null });
    expect(await buyBoxService.alertRows('db', 'M')).toBeNull();
  });

  it('is an empty list (not null) when the seller has nothing to check', async () => {
    vi.mocked(openSpApiSession).mockResolvedValue(session);
    query.mockResolvedValue([[]]);
    expect(await buyBoxService.alertRows('db', 'M')).toEqual([]);
  });
});
