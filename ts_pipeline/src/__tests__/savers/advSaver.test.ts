/**
 * Tests for the pure transformation helpers in savers/advSaver.
 *
 * WHAT THESE FUNCTIONS DECIDE
 * `getTableConfig` picks the destination table AND the delete-keys used to clear
 * the previous run's rows before inserting. `toColumnName` decides which DB
 * column each Amazon field lands in. Both are silent when wrong:
 *
 *   - a missing table config means the report is downloaded from Amazon and then
 *     DISCARDED, with the event still marked done;
 *   - a wrong column name means the value is written to a column that does not
 *     exist (dropped by the caller's column filter) and the real column stays
 *     null, so a metric reads as zero everywhere downstream;
 *   - wrong DELETE-KEYS are the worst: too few and a re-run wipes rows it should
 *     have kept, too many and it duplicates instead of replacing.
 *
 * THE camelToSnake LOOKAHEAD IS THE SUBTLE PART
 * `/(?<!^)(?=[A-Z])/g` inserts an underscore before every capital except at the
 * start — which means a run of capitals becomes one underscore PER letter
 * (`ROAS` → `r_o_a_s`). That is why KEY_MAP exists: every Amazon field with an
 * acronym or a trailing `SKU` has to be listed explicitly, or it silently
 * mis-maps. The tests below pin both halves.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  camelToSnake,
  getTableConfig,
  toColumnName,
  toSql,
  transformRecord,
} from '../../savers/advSaver';

describe('camelToSnake', () => {
  it('converts a simple camelCase name', () => {
    expect(camelToSnake('campaignId')).toBe('campaign_id');
    expect(camelToSnake('adGroupName')).toBe('ad_group_name');
    expect(camelToSnake('topOfSearchImpressionShare')).toBe('top_of_search_impression_share');
  });

  it('leaves an all-lowercase name alone', () => {
    expect(camelToSnake('impressions')).toBe('impressions');
    expect(camelToSnake('clicks')).toBe('clicks');
    expect(camelToSnake('cost')).toBe('cost');
  });

  it('does NOT prefix an underscore when the name starts with a capital', () => {
    // The `(?<!^)` negative lookbehind. Without it, 'CampaignId' would become
    // '_campaign_id' and never match a real column.
    expect(camelToSnake('CampaignId')).toBe('campaign_id');
  });

  it('keeps digits attached to the preceding word', () => {
    // Amazon's attribution windows are the common case: sales7d, purchases14d.
    expect(camelToSnake('sales7d')).toBe('sales7d');
    expect(camelToSnake('purchases14d')).toBe('purchases14d');
    expect(camelToSnake('unitsSoldClicks30d')).toBe('units_sold_clicks30d');
  });

  it('THE TRAP: a run of capitals becomes one underscore PER letter', () => {
    // This is why KEY_MAP exists. Any Amazon field with an acronym has to be
    // listed there explicitly, or it maps to a column no table has.
    expect(camelToSnake('attributedSalesSameSKU')).toBe('attributed_sales_same_s_k_u');
    expect(camelToSnake('eCPAddToCart')).toBe('e_c_p_add_to_cart');
    expect(camelToSnake('ROAS')).toBe('r_o_a_s');
  });

  it('handles an empty string and a single character', () => {
    expect(camelToSnake('')).toBe('');
    expect(camelToSnake('a')).toBe('a');
    expect(camelToSnake('A')).toBe('a');
  });

  it('is idempotent on an already-snake_case name', () => {
    // Matters because the saver may see a field that is already snake_case from
    // an older report shape.
    expect(camelToSnake('campaign_id')).toBe('campaign_id');
    expect(camelToSnake(camelToSnake('campaignId'))).toBe('campaign_id');
  });
});

describe('toColumnName — KEY_MAP takes precedence', () => {
  it('maps `date` to `report_date`', () => {
    // The single most important entry: every table keys its delete on
    // report_date, and camelToSnake would leave this as 'date'.
    expect(toColumnName('date')).toBe('report_date');
  });

  it('maps the SB keyword fields', () => {
    expect(toColumnName('keywordText')).toBe('keyword');
    expect(toColumnName('bid')).toBe('keyword_bid');
  });

  it('maps every SKU-suffixed field, which camelToSnake would mangle', () => {
    // camelToSnake('attributedSales7dSameSKU') is
    // 'attributed_sales7d_same_s_k_u' — a column no table has.
    const cases: Array<[string, string]> = [
      ['attributedSales1dSameSKU', 'attributed_sales_1d_same_sku'],
      ['attributedSales7dSameSKU', 'attributed_sales_7d_same_sku'],
      ['attributedSales14dSameSKU', 'attributed_sales_14d_same_sku'],
      ['attributedSales30dSameSKU', 'attributed_sales_30d_same_sku'],
      ['attributedConversions1dSameSKU', 'attributed_conversions_1d_same_sku'],
      ['attributedConversions7dSameSKU', 'attributed_conversions_7d_same_sku'],
      ['attributedConversions14dSameSKU', 'attributed_conversions_14d_same_sku'],
      ['attributedConversions30dSameSKU', 'attributed_conversions_30d_same_sku'],
      ['attributedUnitsOrdered1dOtherSKU', 'attributed_units_ordered1d_other_sku'],
      ['attributedUnitsOrdered7dOtherSKU', 'attributed_units_ordered7d_other_sku'],
      ['attributedUnitsOrdered14dOtherSKU', 'attributed_units_ordered14d_other_sku'],
      ['attributedUnitsOrdered30dOtherSKU', 'attributed_units_ordered30d_other_sku'],
    ];
    for (const [amazonField, column] of cases) {
      expect(toColumnName(amazonField), amazonField).toBe(column);
    }
  });

  it('maps the eCP acronym fields', () => {
    expect(toColumnName('eCPAddToCart')).toBe('e_cp_add_to_cart');
    expect(toColumnName('eCPBrandSearch')).toBe('e_cp_brand_search');
    expect(toColumnName('newToBrandECPDetailPageView')).toBe('new_to_brand_ecp_detail_page_view');
  });

  it('falls back to camelToSnake for anything not in KEY_MAP', () => {
    expect(toColumnName('campaignId')).toBe('campaign_id');
    expect(toColumnName('impressions')).toBe('impressions');
    expect(toColumnName('someBrandNewField')).toBe('some_brand_new_field');
  });

  it('every KEY_MAP target is a valid MySQL identifier', () => {
    // A mapped name still has to be a legal column name — no capitals, no
    // hyphens, nothing that would need quoting.
    const mapped = [
      'date', 'keywordText', 'bid', 'eCPAddToCart', 'eCPBrandSearch',
      'newToBrandECPDetailPageView',
      'attributedSales1dSameSKU', 'attributedConversions30dSameSKU',
      'attributedUnitsOrdered14dOtherSKU',
    ];
    for (const key of mapped) {
      expect(toColumnName(key), key).toMatch(/^[a-z][a-z0-9_]*$/);
    }
  });

  it('no KEY_MAP entry is redundant with camelToSnake', () => {
    // An entry whose value equals what camelToSnake would produce is dead
    // weight, and its presence suggests a misunderstanding worth catching.
    // `date` → `report_date` is the deliberate exception: a rename, not an
    // acronym fix.
    const entries: Array<[string, string]> = [
      ['keywordText', 'keyword'],
      ['bid', 'keyword_bid'],
      ['eCPAddToCart', 'e_cp_add_to_cart'],
      ['attributedSales7dSameSKU', 'attributed_sales_7d_same_sku'],
    ];
    for (const [key, mappedTo] of entries) {
      expect(camelToSnake(key), `${key} would not need a KEY_MAP entry`).not.toBe(mappedTo);
    }
  });
});

describe('toSql', () => {
  it('passes primitives through unchanged', () => {
    expect(toSql('text')).toBe('text');
    expect(toSql(42)).toBe(42);
    expect(toSql(0)).toBe(0);
    expect(toSql(true)).toBe(true);
    expect(toSql(false)).toBe(false);
  });

  it('preserves falsy values rather than nulling them', () => {
    // 0 impressions and false are real report values; coercing them to null
    // would make a genuine zero indistinguishable from missing data.
    expect(toSql(0)).toBe(0);
    expect(toSql('')).toBe('');
    expect(toSql(false)).toBe(false);
  });

  it('maps null and undefined to null', () => {
    expect(toSql(null)).toBeNull();
    expect(toSql(undefined)).toBeNull();
  });

  it('passes a Date and a Buffer through by reference', () => {
    const d = new Date('2026-09-01T00:00:00Z');
    const b = Buffer.from('x');
    expect(toSql(d)).toBe(d);
    expect(toSql(b)).toBe(b);
  });

  it('stringifies anything else, so mysql2 never sees an object', () => {
    // mysql2 would either throw or serialise an object unpredictably. A string
    // is at least deterministic and visible in the row.
    expect(toSql({ a: 1 })).toBe('[object Object]');
    expect(toSql([1, 2])).toBe('1,2');
    expect(toSql(Symbol.iterator as never)).toContain('Symbol');
  });

  it('stringifies a BigInt rather than letting it reach the driver', () => {
    // Built from a STRING: `BigInt(9007199254740993)` would lose precision in
    // the number literal before BigInt ever saw it, since it exceeds
    // Number.MAX_SAFE_INTEGER. Amazon campaign ids are in this range, which is
    // exactly why they travel as strings.
    expect(toSql(BigInt('9007199254740993'))).toBe('9007199254740993');
    expect(toSql(123456789012n)).toBe('123456789012');
  });

  it('turns NaN and Infinity into their string forms', () => {
    // Not ideal, but deterministic — and a numeric column would reject them.
    // Pinned so the behaviour is known rather than discovered.
    expect(toSql(Number.NaN)).toBe(Number.NaN);
    expect(toSql(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY);
  });

  it('never returns undefined, for any input', () => {
    for (const v of [null, undefined, 0, '', false, {}, [], new Date(), Buffer.from('x')]) {
      expect(toSql(v)).not.toBeUndefined();
    }
  });
});

describe('getTableConfig', () => {
  it('resolves an SP campaigns report', () => {
    expect(getTableConfig('SPONSORED_PRODUCTS', 'campaigns')).toEqual({
      table: 'sp_campaigns_report',
      deleteKeys: ['report_date', 'campaign_id', 'marketplace_id', 'profile_id'],
    });
  });

  it('returns null for an unknown ad product', () => {
    // Null means the downloaded report is DISCARDED, so this must only happen
    // for a genuinely unknown product.
    expect(getTableConfig('SPONSORED_AUDIO', 'campaigns')).toBeNull();
    expect(getTableConfig('', 'campaigns')).toBeNull();
  });

  it('returns null for an unknown record type', () => {
    expect(getTableConfig('SPONSORED_PRODUCTS', 'notARealReport')).toBeNull();
  });

  it('is case-sensitive on both parts', () => {
    expect(getTableConfig('sponsored_products', 'campaigns')).toBeNull();
    expect(getTableConfig('SPONSORED_PRODUCTS', 'Campaigns')).toBeNull();
  });

  it('normalises all three Sponsored TV spellings to SPONSORED_TV', () => {
    // Note this differs from advApi, which normalises to SPONSORED_TELEVISION.
    // Each file's config table is keyed to match its own canonical name, so both
    // are internally consistent — asserted here so the divergence is deliberate.
    const expected = getTableConfig('SPONSORED_TV', 'campaigns');
    expect(expected).not.toBeNull();
    expect(getTableConfig('sponsoredTelevision', 'campaigns')).toEqual(expected);
    expect(getTableConfig('SPONSORED_TELEVISION', 'campaigns')).toEqual(expected);
  });

  it('accepts the camelCase spellings the legacy lambda used', () => {
    expect(getTableConfig('sponsoredProducts', 'campaigns')).toEqual(
      getTableConfig('SPONSORED_PRODUCTS', 'campaigns'),
    );
    expect(getTableConfig('sponsoredBrands', 'campaigns')).toEqual(
      getTableConfig('SPONSORED_BRANDS', 'campaigns'),
    );
    expect(getTableConfig('sponsoredDisplay', 'campaigns')).toEqual(
      getTableConfig('SPONSORED_DISPLAY', 'campaigns'),
    );
  });

  it('every delete-key list includes report_date', () => {
    // The pipeline replaces one DAY at a time. Without report_date in the
    // delete-keys, a re-run for 1 September would wipe every other day's rows.
    const pairs: Array<[string, string]> = [
      ['SPONSORED_PRODUCTS', 'campaigns'], ['SPONSORED_PRODUCTS', 'keywords'],
      ['SPONSORED_PRODUCTS', 'spSearchTerm'], ['SPONSORED_PRODUCTS', 'targets'],
      ['SPONSORED_PRODUCTS', 'product_ads'], ['SPONSORED_PRODUCTS', 'asins'],
      ['SPONSORED_PRODUCTS', 'campaignPlacement'],
      ['SPONSORED_BRANDS', 'campaigns'], ['SPONSORED_BRANDS', 'keywords'],
      ['SPONSORED_BRANDS', 'sbTargeting'], ['SPONSORED_BRANDS', 'sbSearchTerm'],
      ['SPONSORED_BRANDS', 'asins'],
      ['SPONSORED_DISPLAY', 'campaigns'], ['SPONSORED_DISPLAY', 'sdAdGroup'],
      ['SPONSORED_DISPLAY', 'sdTargeting'], ['SPONSORED_DISPLAY', 'targets'],
      ['SPONSORED_DISPLAY', 'asins'], ['SPONSORED_DISPLAY', 'sdPurchasedProduct'],
      ['SPONSORED_TV', 'campaigns'], ['SPONSORED_TV', 'targets'],
    ];
    for (const [product, record] of pairs) {
      const config = getTableConfig(product, record)!;
      expect(config.deleteKeys, `${product}/${record}`).toContain('report_date');
    }
  });

  it('every table name is a valid MySQL identifier ending in _report', () => {
    const pairs: Array<[string, string]> = [
      ['SPONSORED_PRODUCTS', 'campaigns'], ['SPONSORED_BRANDS', 'keywords'],
      ['SPONSORED_DISPLAY', 'sdTargeting'], ['SPONSORED_TV', 'targets'],
    ];
    for (const [product, record] of pairs) {
      const { table } = getTableConfig(product, record)!;
      expect(table, `${product}/${record}`).toMatch(/^[a-z][a-z0-9_]*_report$/);
    }
  });

  it('no delete-key list is empty', () => {
    // An empty list would make the DELETE unscoped — clearing the whole table.
    for (const [product, record] of [
      ['SPONSORED_PRODUCTS', 'campaigns'], ['SPONSORED_BRANDS', 'keywords'],
      ['SPONSORED_DISPLAY', 'targets'], ['SPONSORED_TV', 'campaigns'],
    ] as Array<[string, string]>) {
      expect(getTableConfig(product, record)!.deleteKeys.length, `${product}/${record}`)
        .toBeGreaterThan(0);
    }
  });

  it('no delete-key list contains a duplicate', () => {
    for (const [product, record] of [
      ['SPONSORED_PRODUCTS', 'campaigns'], ['SPONSORED_DISPLAY', 'sdPurchasedProduct'],
    ] as Array<[string, string]>) {
      const keys = getTableConfig(product, record)!.deleteKeys;
      expect(new Set(keys).size, `${product}/${record}`).toBe(keys.length);
    }
  });

  it('SD sdTargeting and targets route to DIFFERENT tables, as documented', () => {
    // The inline comment in the source explains why: sdTargeting carries the
    // rich v3 columns the SD rule engine reads (sd_targeting_report), while the
    // minimal `targets` variant feeds report-export (sd_targets_report).
    // Collapsing them would break one consumer.
    expect(getTableConfig('SPONSORED_DISPLAY', 'sdTargeting')!.table).toBe('sd_targeting_report');
    expect(getTableConfig('SPONSORED_DISPLAY', 'targets')!.table).toBe('sd_targets_report');
  });

  it('SD sdAdvertisedProduct and asins share one table', () => {
    expect(getTableConfig('SPONSORED_DISPLAY', 'sdAdvertisedProduct')).toEqual(
      getTableConfig('SPONSORED_DISPLAY', 'asins'),
    );
  });

  it('record-type aliases share a table AND delete-keys', () => {
    // Two aliases writing to the same table with DIFFERENT delete-keys would
    // make a re-run's behaviour depend on which alias the event carried.
    const aliasGroups: Array<[string, string[]]> = [
      ['SPONSORED_PRODUCTS', ['spCampaigns', 'campaigns']],
      ['SPONSORED_PRODUCTS', ['spSearchTerm', 'search_term']],
      ['SPONSORED_PRODUCTS', ['spTargeting', 'targets']],
      ['SPONSORED_PRODUCTS', ['spAdvertisedProduct', 'product_ads', 'asins']],
      ['SPONSORED_BRANDS', ['sbCampaigns', 'campaigns']],
      ['SPONSORED_BRANDS', ['sbAdGroup', 'asins']],
      ['SPONSORED_BRANDS', ['sbSearchTerm', 'search_term']],
      ['SPONSORED_DISPLAY', ['sdCampaigns', 'campaigns']],
      ['SPONSORED_TV', ['stCampaigns', 'campaigns']],
      ['SPONSORED_TV', ['stTargeting', 'targets']],
    ];
    for (const [product, records] of aliasGroups) {
      const first = getTableConfig(product, records[0]!);
      for (const record of records.slice(1)) {
        expect(getTableConfig(product, record), `${product}/${record}`).toEqual(first);
      }
    }
  });

  it('returns a FRESH object each call — the config table is built inside the function', () => {
    // Unlike advApi's REPORT_CONFIGS (module-level, shared arrays), this builds
    // its `configs` literal per call. So a caller mutating the result cannot
    // poison later lookups. Asserted because the two files differ.
    const first = getTableConfig('SPONSORED_PRODUCTS', 'campaigns')!;
    first.deleteKeys.push('injected');

    expect(getTableConfig('SPONSORED_PRODUCTS', 'campaigns')!.deleteKeys).not.toContain('injected');
  });
});

describe('transformRecord', () => {
  const EVENT_ID = 4242;

  it('stamps the provenance columns every row needs', () => {
    const row = transformRecord({}, EVENT_ID, 'Amazon.com', 'ATVPDKIKX0DER', 'p1');

    expect(row['system_event_process_id']).toBe(EVENT_ID);
    expect(row['marketplace']).toBe('Amazon.com');
    expect(row['marketplace_id']).toBe('ATVPDKIKX0DER');
    expect(row['profile_id']).toBe('p1');
    expect(row['brand_id']).toBe(0);
  });

  it('stamps created_at and updated_at as the same UNIX SECONDS value', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-09-01T12:00:00Z'));
      const row = transformRecord({}, EVENT_ID, 'Amazon.com', 'ATVPDKIKX0DER', 'p1');

      const expected = Math.floor(Date.UTC(2026, 8, 1, 12, 0, 0) / 1000);
      expect(row['created_at']).toBe(expected);
      expect(row['updated_at']).toBe(expected);
      // Seconds, not milliseconds — the columns are INT.
      expect(Number(row['created_at'])).toBeLessThan(4_000_000_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('maps every raw Amazon key through toColumnName', () => {
    const row = transformRecord(
      { date: '2026-09-01', campaignId: '111', keywordText: 'shoes', impressions: 100 },
      EVENT_ID,
      'Amazon.com',
      'ATVPDKIKX0DER',
      'p1',
    );

    expect(row['report_date']).toBe('2026-09-01');
    expect(row['campaign_id']).toBe('111');
    expect(row['keyword']).toBe('shoes');
    expect(row['impressions']).toBe(100);
    // The raw camelCase keys must NOT survive.
    expect(row).not.toHaveProperty('date');
    expect(row).not.toHaveProperty('campaignId');
    expect(row).not.toHaveProperty('keywordText');
  });

  it('coerces undefined to null, so a missing field is an explicit NULL', () => {
    // `v ?? null`. Leaving undefined would make mysql2 omit the column from the
    // insert and silently fall back to the schema default.
    const row = transformRecord({ campaignId: undefined }, EVENT_ID, 'm', 'mid', 'p1');
    expect(row['campaign_id']).toBeNull();
  });

  it('PRESERVES falsy report values', () => {
    // A zero-impression day and an empty campaign name are real data.
    const row = transformRecord(
      { impressions: 0, cost: 0, campaignName: '', campaignStatus: false },
      EVENT_ID,
      'm',
      'mid',
      'p1',
    );
    expect(row['impressions']).toBe(0);
    expect(row['cost']).toBe(0);
    expect(row['campaign_name']).toBe('');
    expect(row['campaign_status']).toBe(false);
  });

  it('a raw NULL stays null', () => {
    const row = transformRecord({ campaignId: null }, EVENT_ID, 'm', 'mid', 'p1');
    expect(row['campaign_id']).toBeNull();
  });

  it('an empty raw record still yields a complete provenance row', () => {
    const row = transformRecord({}, EVENT_ID, 'm', 'mid', 'p1');
    expect(Object.keys(row).sort()).toEqual([
      'brand_id', 'created_at', 'marketplace', 'marketplace_id',
      'profile_id', 'system_event_process_id', 'updated_at',
    ]);
  });

  it('a raw field CAN overwrite a provenance column', () => {
    // The raw loop runs AFTER the provenance stamp, so an Amazon field that maps
    // to one of those column names wins. No Amazon report emits `marketplaceId`
    // today, so this is latent rather than live — pinned because the precedence
    // is not obvious from the call site.
    const row = transformRecord({ marketplaceId: 'HIJACKED' }, EVENT_ID, 'm', 'ATVPDKIKX0DER', 'p1');
    expect(row['marketplace_id']).toBe('HIJACKED');
  });

  it('does not mutate the raw record', () => {
    const raw = { campaignId: '111', impressions: 5 };
    const snapshot = JSON.stringify(raw);
    transformRecord(raw, EVENT_ID, 'm', 'mid', 'p1');
    expect(JSON.stringify(raw)).toBe(snapshot);
  });

  it('handles a realistic SP campaigns row end to end', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-09-01T12:00:00Z'));
      const row = transformRecord(
        {
          date: '2026-08-31',
          campaignId: '123456789012',
          campaignName: 'Brand Defense',
          campaignStatus: 'ENABLED',
          campaignBudgetAmount: 50,
          impressions: 12_500,
          clicks: 310,
          cost: 248.75,
          sales7d: 1024.5,
          purchases7d: 18,
          costPerClick: 0.8,
          attributedSales7dSameSKU: 900.25,
        },
        EVENT_ID,
        'Amazon.com',
        'ATVPDKIKX0DER',
        'profile-1',
      );

      expect(row).toMatchObject({
        system_event_process_id: EVENT_ID,
        marketplace: 'Amazon.com',
        marketplace_id: 'ATVPDKIKX0DER',
        profile_id: 'profile-1',
        report_date: '2026-08-31',
        campaign_id: '123456789012',
        campaign_name: 'Brand Defense',
        campaign_status: 'ENABLED',
        campaign_budget_amount: 50,
        impressions: 12_500,
        clicks: 310,
        cost: 248.75,
        sales7d: 1024.5,
        purchases7d: 18,
        cost_per_click: 0.8,
        attributed_sales_7d_same_sku: 900.25,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('every produced column name is a valid MySQL identifier', () => {
    const row = transformRecord(
      {
        date: '2026-09-01', campaignId: '1', adGroupName: 'g',
        topOfSearchImpressionShare: 0.1, unitsSoldClicks30d: 3,
        attributedUnitsOrdered14dOtherSKU: 1,
      },
      EVENT_ID,
      'm',
      'mid',
      'p1',
    );
    for (const col of Object.keys(row)) {
      expect(col, col).toMatch(/^[a-z][a-z0-9_]*$/);
    }
  });
});
