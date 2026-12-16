import { beforeEach, describe, expect, it, vi } from 'vitest';

const call = vi.fn();
vi.mock('../../lib/sp-api.client.js', () => ({
  openSpApiSession: vi.fn(async () => ({ accessToken: 't', host: 'h', sellerId: 'SELLER1' })),
  spApiCall: (...args: unknown[]) => call(...args),
}));

const { listingContentService } = await import('../../services/listing-content.service.js');
const MKT = 'ATVPDKIKX0DER';
let n = 0;
const db = () => `db${++n}`; // a new db name each test, the service keeps a cache

beforeEach(() => call.mockReset());

describe('listingContentService.read', () => {
  it('reads each SKU from the Listings Items API with the seller id and the marketplace', async () => {
    call.mockResolvedValue({ status: 200, data: { summaries: [{ marketplaceId: MKT, asin: 'B0X' }], attributes: { bullet_point: [{ value: 'one', marketplace_id: MKT }] } }, rateLimit: 1000, retryAfter: null });
    const r = await listingContentService.read(db(), MKT, ['A B', 'C']);
    expect(r.map((x) => x.ok)).toEqual([true, true]);
    const path = call.mock.calls[0]![2] as string;
    expect(path).toContain('/listings/2021-08-01/items/SELLER1/A%20B?marketplaceIds=ATVPDKIKX0DER&includedData=summaries,attributes,issues');
  });

  it('names a missing SKU, a refusal and a failure apart, and keeps going', async () => {
    call
      .mockResolvedValueOnce({ status: 404, data: null, rateLimit: 1000, retryAfter: null })
      .mockResolvedValueOnce({ status: 403, data: null, rateLimit: 1000, retryAfter: null })
      .mockResolvedValueOnce({ status: 500, data: null, rateLimit: 1000, retryAfter: null });
    const r = await listingContentService.read(db(), MKT, ['a', 'b', 'c']);
    expect(r.map((x) => (x.ok ? 'ok' : x.reason))).toEqual(['not_found', 'refused', 'failed']);
  });

  it('keeps an answer for 10 minutes', async () => {
    call.mockResolvedValue({ status: 200, data: { summaries: [] }, rateLimit: 1000, retryAfter: null });
    const d = db();
    await listingContentService.read(d, MKT, ['same']);
    await listingContentService.read(d, MKT, ['same']);
    expect(call).toHaveBeenCalledTimes(1);
  });
});
