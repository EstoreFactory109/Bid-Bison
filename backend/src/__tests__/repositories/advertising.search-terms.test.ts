/**
 * Tests for the query behind the Keyword Harvesting tab.
 *
 * Three properties, each one a thing the seller can see:
 *
 *  1. Sponsored Brands terms are in the list when asked for, and absent when not — the
 *     negative tab must not offer an SB term it has no Amazon route to negate.
 *  2. Terms already a keyword in a manual campaign are removed IN THE QUERY, never after.
 *     Filtering a fetched page would leave it short and the total counting rows nobody sees.
 *  3. The SB branch is renamed to the SP column names, so the shared metric filters and the
 *     sort keep working over both — an un-renamed SB `sales` column would silently read as
 *     zero ACoS for every SB term.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn(() => ({ query })) }));

const { advertisingRepository } = await import('../../repositories/advertising.repository.js');
const { negateLogSql } = await import('../../utils/harvest-log.util.js');

const DB = 'esf_db_test';
const Q = { marketplace_id: 'ATVPDKIKX0DER', start_date: '2026-09-01', end_date: '2026-10-01' };

/** Both statements answer: the count first, then the page. */
const answer = (): void => {
  query.mockReset();
  query.mockResolvedValueOnce([[{ total: 0 }], []]).mockResolvedValueOnce([[], []]);
};

const sqlOf = (i: number): string => String(query.mock.calls[i]?.[0] ?? '').replace(/\s+/g, ' ');

beforeEach(() => answer());

describe('listSearchTerms, the harvest tab', () => {
  it('reads SP only by default, as before', async () => {
    await advertisingRepository.listSearchTerms(DB, Q, 10, 0);
    expect(sqlOf(1)).toContain('FROM sp_search_term_report');
    expect(sqlOf(1)).not.toContain('sb_search_term_report');
  });

  it('adds Sponsored Brands when asked, renamed to the SP column names', async () => {
    await advertisingRepository.listSearchTerms(DB, Q, 10, 0, { includeSb: true });
    const sql = sqlOf(1);
    expect(sql).toContain('UNION ALL');
    expect(sql).toContain('FROM sb_search_term_report');
    expect(sql).toContain('sales AS sales7d');
    expect(sql).toContain('purchases AS purchases7d');
    expect(sql).toMatch(/'SPONSORED_BRANDS' AS campaign_type/);
  });

  it('hides existing keywords in the query, so the count and the page agree', async () => {
    await advertisingRepository.listSearchTerms(DB, Q, 10, 0, { includeSb: true, hideExisting: true });
    for (const i of [0, 1]) {
      expect(sqlOf(i)).toContain('FROM all_targeting_list');
      expect(sqlOf(i)).toContain('ex.kw IS NULL');
    }
  });

  it('treats any keyword match type as "already there", and ignores archived ones', async () => {
    await advertisingRepository.listSearchTerms(DB, Q, 10, 0, { hideExisting: true });
    const sql = sqlOf(1);
    expect(sql).toContain("match_type IN ('EXACT', 'PHRASE', 'BROAD')");
    expect(sql).toMatch(/<> 'ARCHIVED'/);
  });

  it('shows everything when the seller ticks "show already-added"', async () => {
    await advertisingRepository.listSearchTerms(DB, Q, 10, 0, { includeSb: true, hideExisting: false });
    expect(sqlOf(1)).not.toContain('all_targeting_list');
  });

  it('filters by ad type now that there are two', async () => {
    await advertisingRepository.listSearchTerms(
      DB, { ...Q, campaign_type: ['SPONSORED_BRANDS'] }, 10, 0, { includeSb: true },
    );
    expect(sqlOf(1)).toContain('s.campaign_type IN (?)');
    expect(query.mock.calls[1]?.[1]).toContain('SPONSORED_BRANDS');
  });

  it('falls back to SP when a tenant has no SB table, instead of an empty list', async () => {
    query.mockReset();
    query
      .mockRejectedValueOnce(new Error("Table 'x.sb_search_term_report' doesn't exist"))
      .mockResolvedValueOnce([[{ total: 3 }], []])
      .mockResolvedValueOnce([[{ search_term: 'jeep top' }], []]);

    const out = await advertisingRepository.listSearchTerms(DB, Q, 10, 0, { includeSb: true });
    expect(out.total).toBe(3);
    expect(sqlOf(2)).not.toContain('sb_search_term_report');
  });
});

describe('listSearchTerms, what counts as "already a keyword"', () => {
  it('recovers Sponsored Brands keyword text from the SB search-term report', async () => {
    // The sync stores SB keyword ids but not their text, so all_targeting_list alone would
    // never match an SB keyword and every one of them would be offered again.
    await advertisingRepository.listSearchTerms(DB, Q, 10, 0, { includeSb: true, hideExisting: true });
    expect(sqlOf(1)).toMatch(/JOIN sb_search_term_report st ON st\.keyword_id = a\.keyword_id/);
  });

  it('counts what Bid Bison harvested but the daily sync has not caught up with', async () => {
    await advertisingRepository.listSearchTerms(DB, Q, 10, 0, { hideExisting: true });
    const sql = sqlOf(1);
    expect(sql).toContain('FROM adv_applied_rule_logs');
    expect(sql).toContain(`NOT ${negateLogSql()}`);
  });

  it('leaves the SB recovery out when SB is not read, so the SP-only fallback still runs', async () => {
    await advertisingRepository.listSearchTerms(DB, Q, 10, 0, { hideExisting: true });
    expect(sqlOf(1)).not.toContain('sb_search_term_report');
  });

  it('passes one marketplace parameter per placeholder', async () => {
    await advertisingRepository.listSearchTerms(DB, Q, 10, 0, { includeSb: true, hideExisting: true });
    const sql = String(query.mock.calls[1]?.[0] ?? '');
    const params = query.mock.calls[1]?.[1] as unknown[];
    expect((sql.match(/\?/g) ?? []).length).toBe(params.length);
  });
});

describe('listSearchTerms, the Auto/Manual filter', () => {
  it('narrows Sponsored Products rows only, so SB terms survive the negative tab default', async () => {
    // SB campaigns carry no targeting setting. Applied to every row, "Manual" dropped them all.
    await advertisingRepository.listSearchTerms(
      DB, { ...Q, targeting_type: ['MANUAL'] }, 10, 0, { includeSb: true },
    );
    expect(sqlOf(1)).toContain("(s.campaign_type <> 'SPONSORED_PRODUCTS' OR s.campaign_id IN (SELECT campaign_id FROM all_campaign_list");
  });
});

describe('listSearchTerms, ASIN search terms', () => {
  it('lists ASIN terms (they are harvested as product targets) instead of filtering them out', async () => {
    await advertisingRepository.listSearchTerms(DB, Q, 10, 0, { includeSb: true, hideExisting: true });
    expect(sqlOf(1)).not.toMatch(/NOT \(LOWER\(TRIM\(search_term\)\) REGEXP/);
  });

  it('hides ASINs that are already a product target or a negative product target', async () => {
    await advertisingRepository.listSearchTerms(DB, Q, 10, 0, { hideExisting: true });
    const sql = sqlOf(1);
    expect(sql).toContain("REGEXP '^asin=\"b0[a-z0-9]{8}\"$'");
    expect(sql).toContain('FROM advertising_product_targeting');
    expect(sql).toContain('FROM advertising_negative_product_targeting');
    expect(sql).toContain("UPPER(targeting_expression_type) = 'ASIN_SAME_AS'");
  });
});

describe('getHarvestedTermsInfo, ASIN terms', () => {
  it('reports existing product targets as ASIN_SAME_AS placements, per campaign', async () => {
    query.mockReset();
    query
      .mockResolvedValueOnce([[], []])
      .mockResolvedValueOnce([[{ kw: 'b0abcdef12', campaign_id: 'c9', match_type: 'ASIN_SAME_AS', campaign_name: 'PT' }], []]);
    const { existing } = await advertisingRepository.getHarvestedTermsInfo(DB, Q.marketplace_id, ['B0ABCDEF12', 'dog bed']);
    const sql = sqlOf(1);
    const params = query.mock.calls[1]?.[1] as unknown[];
    expect(sql).toContain('FROM advertising_product_targeting');
    expect((String(query.mock.calls[1]?.[0]).match(/\?/g) ?? []).length).toBe(params.length);
    expect(existing.get('b0abcdef12')?.placements).toEqual([{ campaignId: 'c9', matchType: 'ASIN_SAME_AS' }]);
  });

  it('adds no product-target lookup when no term is an ASIN', async () => {
    query.mockReset();
    query.mockResolvedValue([[], []]);
    await advertisingRepository.getHarvestedTermsInfo(DB, Q.marketplace_id, ['dog bed']);
    expect(sqlOf(1)).not.toContain('advertising_product_targeting');
  });
});
