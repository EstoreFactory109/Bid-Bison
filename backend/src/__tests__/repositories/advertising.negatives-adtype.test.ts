/**
 * Tests for the ad type on stored negatives.
 *
 * SP and SB negatives are listed by different Amazon endpoints. The nightly reconcile
 * soft-deletes every row its listing did not see, so it must only ever look at rows of the
 * ad type it listed. Unscoped, a day when only the SB listing failed would let the SP pass
 * wipe every SB negative off the Manage negatives page.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn(() => ({ query })) }));

const { advertisingRepository } = await import('../../repositories/advertising.repository.js');

const sqlOf = (i: number): string => String(query.mock.calls[i]?.[0] ?? '').replace(/\s+/g, ' ');

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue([{ affectedRows: 0 }, []]);
});

describe('softDeleteNegativesMissingFromSync', () => {
  it('reconciles Sponsored Products rows by default, counting old untagged rows as SP', async () => {
    await advertisingRepository.softDeleteNegativesMissingFromSync('esf_db_test', 'M', 'keyword', 100);
    expect(sqlOf(0)).toContain("COALESCE(advertising_type, 'SPONSORED_PRODUCTS') = ?");
    expect(query.mock.calls[0]?.[1]).toContain('SPONSORED_PRODUCTS');
  });

  it('reconciles only SB rows on the SB pass', async () => {
    await advertisingRepository.softDeleteNegativesMissingFromSync('esf_db_test', 'M', 'keyword', 100, 'SPONSORED_BRANDS');
    expect(query.mock.calls[0]?.[1]).toContain('SPONSORED_BRANDS');
    expect(query.mock.calls[0]?.[1]).not.toContain('SPONSORED_PRODUCTS');
  });
});

describe('upsertNegatives', () => {
  it('stores the ad type each row carries', async () => {
    await advertisingRepository.upsertNegatives('esf_db_test', 'M', 'p1', [{
      amazon_id: '9', level: 'AD_GROUP', entity: 'keyword', campaign_id: 'c', ad_group_id: 'g',
      keyword_text: 'free', match_type: 'NEGATIVE_EXACT', expression_type: null, expression_value: null,
      state: 'ENABLED', advertising_type: 'SPONSORED_BRANDS',
    }], 100);
    expect((query.mock.calls[0]?.[1] as unknown[])[0]).toBe('SPONSORED_BRANDS');
    expect(sqlOf(0)).toContain('advertising_type=VALUES(advertising_type)');
  });
});
