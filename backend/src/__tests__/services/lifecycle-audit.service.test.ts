/**
 * Tests for the first-audit numbers flow 2 quotes. The tenant DB is scripted
 * per query, so the arithmetic is checked exactly:
 *  - wasted spend sums zero-order keywords AND targets across SP, SB and SD;
 *  - only keywords (not product/auto targets) count as zero-sale keywords and
 *    can be the worst keyword;
 *  - "above target ACoS" counts a campaign with spend and no sales, and is
 *    unknown (null) — not zero — when the seller has no target;
 *  - any read failure yields no audit at all, never a partial one.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();
const snapshot = vi.fn();

vi.mock('../../lib/tenant-db.js', () => ({
  getTenantPool: () => ({ query: (...a: unknown[]) => query(...a) }),
}));
vi.mock('../../repositories/advertising.repository.js', () => ({
  advertisingRepository: { getCampaignMetricsSnapshot: (...a: unknown[]) => snapshot(...a) },
}));

const { computeAudit } = await import('../../services/lifecycle-audit.service.js');

function script(rows: { sp?: object[]; sb?: object[]; sd?: object[]; missed?: number }) {
  query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM sp_targeting_report')) return [rows.sp ?? []];
    if (sql.includes('FROM sb_targeting_report')) return [rows.sb ?? []];
    if (sql.includes('FROM sd_targeting_report')) return [rows.sd ?? []];
    if (sql.includes('sp_search_term_report')) return [[{ n: rows.missed ?? 0 }]];
    throw new Error(`unexpected query: ${sql.slice(0, 60)}`);
  });
}

beforeEach(() => {
  snapshot.mockResolvedValue({
    sp: [
      { campaign_id: 'c1', spend: 500, sales: 1000 }, // 50% ACoS
      { campaign_id: 'c2', spend: 200, sales: 2000 }, // 10%
      { campaign_id: 'c3', spend: 80, sales: 0 },     // spend, no sales → above any target
    ],
    sb: [{ campaign_id: 'c4', spend: 120, sales: 300 }], // 40%
    sd: [],
  });
});

describe('computeAudit', () => {
  it('adds up zero-sale spend across SP, SB and SD, keywords and targets alike', async () => {
    script({
      sp: [
        { label: 'kids toys', is_keyword: 1, spend: 310.5, clicks: 120 },
        { label: 'asin="B0ABCDEFGH"', is_keyword: 0, spend: 90, clicks: 40 },
        { label: 'wooden blocks', is_keyword: 1, spend: 45, clicks: 30 },
      ],
      sb: [{ label: 'toy brand', is_keyword: 1, spend: 60, clicks: 15 }],
      sd: [{ label: 'views remarketing', is_keyword: 0, spend: 25, clicks: 9 }],
      missed: 12,
    });

    const audit = await computeAudit('esf_db_x', 'ATVPDKIKX0DER', { currency: 'USD', targetAcos: 30 });

    expect(audit).toMatchObject({
      marketplace_id: 'ATVPDKIKX0DER',
      currency: 'USD',
      wasted_spend: 530.5,
      zero_sale_keywords: 3,
      worst_keyword: 'kids toys',
      worst_keyword_spend: 310.5,
      worst_keyword_clicks: 120,
      high_acos_campaigns: 3, // c1 (50%), c3 (no sales), c4 (40%) — not c2 (10%)
      target_acos: 30,
      missed_terms: 12,
      monthly_ad_spend: 900,
    });
  });

  it('never names a product target, or an unlabeled keyword, as the worst keyword', async () => {
    script({
      sp: [
        { label: 'asin="B0ABCDEFGH"', is_keyword: 0, spend: 900, clicks: 400 },
        { label: null, is_keyword: 1, spend: 500, clicks: 100 },
        { label: 'small one', is_keyword: 1, spend: 5, clicks: 2 },
      ],
    });
    const audit = await computeAudit('esf_db_x', 'ATVPDKIKX0DER', { currency: 'USD', targetAcos: 30 });
    expect(audit?.worst_keyword).toBe('small one');
    expect(audit?.zero_sale_keywords).toBe(2);
  });

  it('leaves high_acos_campaigns unknown when there is no target to compare with', async () => {
    script({});
    const audit = await computeAudit('esf_db_x', 'ATVPDKIKX0DER', { currency: 'USD', targetAcos: null });
    expect(audit?.high_acos_campaigns).toBeNull();
    expect(audit?.worst_keyword).toBeNull();
    expect(audit?.wasted_spend).toBe(0);
  });

  it('scopes every query to the marketplace', async () => {
    script({});
    await computeAudit('esf_db_x', 'A1F83G8C2ARO7P', { currency: 'GBP', targetAcos: 25 });
    for (const call of query.mock.calls) expect(call[1]).toContain('A1F83G8C2ARO7P');
    expect(snapshot.mock.calls[0]?.[1]).toBe('A1F83G8C2ARO7P');
  });

  it('returns no audit at all when a query fails', async () => {
    query.mockRejectedValue(new Error('Unknown column'));
    expect(await computeAudit('esf_db_x', 'ATVPDKIKX0DER', { currency: 'USD', targetAcos: 30 })).toBeNull();
  });
});
